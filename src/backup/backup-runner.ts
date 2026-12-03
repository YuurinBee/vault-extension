/**
 * Runs backup jobs in the service worker, one at a time: Android's
 * `WorkManagerBackupWorkScheduler` with its two workers
 * (`background/BackupWorkers.kt` in `vault-kotlin`) and the engine's mutex.
 *
 * Jobs, and what starts them (plan, "Session and lock rules"):
 * | Job         | Android                          | Started by                                         |
 * | ----------- | -------------------------------- | -------------------------------------------------- |
 * | `vault-key` | `VaultKeyConsolidationWorker`    | unlock (if due), setup, the user's Back up now      |
 * | `keys`      | `KeyConsolidationWorker` (all)   | unlock (if due), setup, the user's Back up now      |
 * | `key`       | `KeyConsolidationWorker` (one)   | Create New Key, a key's Back up now                 |
 *
 * Rules:
 * - **Only while unlocked.** Each job takes the passphrase from the session
 *   when it starts, never from the queue. Locked, the queue is dropped; the
 *   next unlock queues the startup jobs again (Android fails closed and
 *   re-enqueues after unlock in the same way).
 * - **One at a time, in order.** A job already waiting is not queued twice;
 *   its `force` flag is merged. A job equal to the one running is queued
 *   again, because the running one may have read the key list already
 *   (Android's `APPEND_OR_REPLACE`).
 * - **Retry with backoff** when the clock and network check blocks a job,
 *   when a job throws, and while the Vault Key's backup has no quorum: 30 s,
 *   doubling, at most 15 minutes (Android: WorkManager's exponential backoff
 *   from 30 s). Each job has its own backoff, so a Vault Key job waiting for
 *   quorum never holds up key jobs behind it (Android keeps the two in
 *   separate work queues). Failures at single sources are not retried here:
 *   they are pending in the saved status, and the next run is due because of
 *   them.
 * - **Survives the worker stopping.** The queue lives in
 *   `chrome.storage.session` (memory only, wiped on lock), and an alarm is
 *   kept while jobs wait, so Chrome wakes the worker to resume. While a job
 *   runs, a keep-alive call every 20 s stops Chrome from treating the worker
 *   as idle during long network waits.
 */
import type { BackupOverview } from '../messages.js';
import { consolidateKey, consolidateKeys, type KeyConsolidationDeps, type KeyConsolidationRun } from './key-consolidation.js';
import { checkRemoteReadiness, type RemoteReadiness } from './remote-readiness.js';
import { DEFAULT_BACKUP_SOURCES, runVaultKeyBackup, type VaultKeyBackupDeps } from './vault-key-backup.js';
import type { StorageArea } from '../storage/area.js';
import { readKeyBackupStatus } from '../storage/key-backup-status.js';
import { isVaultKeyBackupDue, readVaultKeyBackupStatus, recordVaultKeyBackupRun } from '../storage/vault-key-backup-status.js';
import type { VaultKeyRecord } from '../storage/vault-key-record.js';

export type BackupJob = { kind: 'vault-key'; force: boolean } | { kind: 'keys'; force: boolean } | { kind: 'key'; createdAt: number };

/** Why a session started: decides which jobs follow it. */
export type UnlockReason = 'unlock' | 'import' | 'recover';

/** Key in `chrome.storage.session`; wiped with the rest of the session on lock. */
export const BACKUP_QUEUE_KEY = 'backupQueue';

export const RETRY_BASE_MS = 30_000;
export const RETRY_MAX_MS = 15 * 60_000;
/** If the worker stops mid-job, the alarm resumes the queue after this long. */
export const RESUME_AFTER_MS = 60_000;
const KEEP_ALIVE_MS = 20_000;

interface QueuedJob {
  job: BackupJob;
  /** Consecutive retries, for the backoff. */
  attempts: number;
  /** Not before this time (ms since the epoch); `null` to run when its turn comes. */
  retryAt: number | null;
}

interface QueueState {
  /** In the order they were queued; the first one that is not waiting out a backoff runs next. */
  entries: QueuedJob[];
  /** The clock and network check's verdict when it last blocked a job, until a job completes. */
  blocked: 'no-internet' | 'device-time-incorrect' | null;
}

function isJob(value: unknown): value is BackupJob {
  if (typeof value !== 'object' || value === null) return false;
  const job = value as Record<string, unknown>;
  if (job.kind === 'vault-key' || job.kind === 'keys') return typeof job.force === 'boolean';
  return job.kind === 'key' && typeof job.createdAt === 'number' && Number.isSafeInteger(job.createdAt) && job.createdAt > 0;
}

function parseEntry(value: unknown): QueuedJob | null {
  if (typeof value !== 'object' || value === null) return null;
  const e = value as Record<string, unknown>;
  if (!isJob(e.job)) return null;
  const attempts = typeof e.attempts === 'number' && Number.isSafeInteger(e.attempts) && e.attempts >= 0 ? e.attempts : 0;
  const retryAt = typeof e.retryAt === 'number' && Number.isFinite(e.retryAt) ? e.retryAt : null;
  return { job: e.job, attempts, retryAt };
}

/** Reads the stored queue; anything invalid is dropped (the next unlock queues the startup jobs again). */
function parseQueue(value: unknown): QueueState {
  if (typeof value !== 'object' || value === null) return { entries: [], blocked: null };
  const q = value as Record<string, unknown>;
  const entries = Array.isArray(q.entries) ? q.entries.map(parseEntry).filter((e): e is QueuedJob => e !== null) : [];
  const blocked = q.blocked === 'no-internet' || q.blocked === 'device-time-incorrect' ? q.blocked : null;
  return { entries, blocked };
}

/** The first job allowed to run now, or `null`. */
function nextEntry(state: QueueState, now: number): QueuedJob | null {
  return state.entries.find((entry) => entry.retryAt === null || entry.retryAt <= now) ?? null;
}

/** The earliest pending retry time, or `null` when nothing waits out a backoff. */
function earliestRetry(state: QueueState): number | null {
  const times = state.entries.flatMap((entry) => (entry.retryAt === null ? [] : [entry.retryAt]));
  return times.length === 0 ? null : Math.min(...times);
}

const sameJob = (a: BackupJob, b: BackupJob) =>
  a.kind === b.kind && (a.kind !== 'key' || a.createdAt === (b as Extract<BackupJob, { kind: 'key' }>).createdAt);

/** Backoff before the given retry (1 = first retry). */
export function retryDelay(attempt: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1), RETRY_MAX_MS);
}

type JobOutcome = 'done' | { retry: 'blocked'; readiness: 'no-internet' | 'device-time-incorrect' } | { retry: 'again' };

export interface BackupRunnerDeps {
  local: StorageArea;
  /** `chrome.storage.session`. */
  session: StorageArea;
  now(): number;
  /** The unlocked session's passphrase and Vault Key, or `null` when locked. Reading it is not user activity. */
  secrets(): Promise<{ passphrase: string; vaultKey: VaultKeyRecord } | null>;
  /** Arms the single wake-up alarm; replaces an earlier one. */
  scheduleWake(at: number): Promise<void>;
  cancelWake(): Promise<void>;
  /** Called when progress or the queue changes; must not throw. */
  notify(): void;
  /** Periodic extension API call while a job runs; production calls `chrome.runtime.getPlatformInfo`. */
  keepAlive?(): void;
  checkReadiness?(): Promise<RemoteReadiness>;
  /** Tests replace the engines' network and bcrypt. */
  vaultKeyDeps?: Partial<VaultKeyBackupDeps>;
  keyDeps?: Partial<KeyConsolidationDeps>;
}

export class BackupRunner {
  private running: BackupJob | null = null;
  private draining: Promise<void> | null = null;
  // Serializes changes to the stored queue within this worker instance.
  private queueLock: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: BackupRunnerDeps) {}

  private withQueue<T>(task: (state: QueueState) => Promise<{ state: QueueState | null; value: T }>): Promise<T> {
    const run = this.queueLock.then(async () => {
      const state = parseQueue((await this.deps.session.get(BACKUP_QUEUE_KEY))[BACKUP_QUEUE_KEY]);
      const { state: next, value } = await task(state);
      if (next !== null) await this.deps.session.set({ [BACKUP_QUEUE_KEY]: next });
      return value;
    });
    this.queueLock = run.catch(() => undefined);
    return run;
  }

  /** Queues jobs and starts working on them. Resolves once queued, not when done. */
  async enqueue(jobs: BackupJob[]): Promise<void> {
    if ((await this.deps.secrets()) === null) return;
    await this.withQueue(async (state) => {
      const entries = [...state.entries];
      // The running job keeps its entry until it finishes; never merge into it.
      const runningIndex = this.running === null ? -1 : entries.findIndex((entry) => sameJob(entry.job, this.running!));
      for (const job of jobs) {
        const existing = entries.findIndex((entry, i) => i !== runningIndex && sameJob(entry.job, job));
        if (existing === -1) {
          entries.push({ job, attempts: 0, retryAt: null });
          continue;
        }
        const queued = entries[existing]!;
        const merged = job.kind === 'key' ? queued.job : { ...job, force: (queued.job as typeof job).force || job.force };
        // Asking again is a reason to try now rather than wait out a backoff.
        entries[existing] = { ...queued, job: merged, retryAt: null };
      }
      return { state: { ...state, entries }, value: undefined };
    });
    this.deps.notify();
    void this.drain();
  }

  /** Jobs that follow a new session (Android's `scheduleStartupConsolidation`, setup and recovery). */
  onUnlocked(reason: UnlockReason): Promise<void> {
    // After unlock both cycles still apply freshness; setup forces them, as
    // Android's setup runs the Vault Key backup and then a manual cycle.
    const force = reason !== 'unlock';
    return this.enqueue([
      { kind: 'vault-key', force: reason === 'import' },
      { kind: 'keys', force },
    ]);
  }

  /** The alarm fired, or the worker started: continue any waiting work. */
  resume(): Promise<void> {
    return this.drain();
  }

  /** Runs queued jobs until the queue is empty, a backoff is due, or the session locks. */
  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = this.drainLoop().finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async drainLoop(): Promise<void> {
    const keepAlive = this.deps.keepAlive ? setInterval(() => this.deps.keepAlive!(), KEEP_ALIVE_MS) : null;
    try {
      for (;;) {
        const state = parseQueue((await this.deps.session.get(BACKUP_QUEUE_KEY))[BACKUP_QUEUE_KEY]);
        if (state.entries.length === 0) {
          await this.deps.cancelWake();
          return;
        }
        const entry = nextEntry(state, this.deps.now());
        if (entry === null) {
          // Every job is waiting out a backoff: sleep until the first is due.
          await this.deps.scheduleWake(earliestRetry(state)!);
          return;
        }
        const job = entry.job;
        const secrets = await this.deps.secrets();
        if (secrets === null) {
          // Locked: no remote work starts, and nothing waits for the next session.
          await this.deps.session.remove(BACKUP_QUEUE_KEY);
          await this.deps.cancelWake();
          this.deps.notify();
          return;
        }

        await this.deps.scheduleWake(this.deps.now() + RESUME_AFTER_MS);
        this.running = job;
        this.deps.notify();
        let outcome: JobOutcome;
        try {
          outcome = await this.runJob(job, secrets.vaultKey, secrets.passphrase);
        } catch (error) {
          // The engines turn source failures into statuses; anything thrown is
          // unexpected. Log only its type: messages could echo input.
          console.error('Backup job failed:', error instanceof Error ? error.name : typeof error);
          outcome = { retry: 'again' };
        } finally {
          this.running = null;
        }
        await this.finishJob(job, outcome);
        this.deps.notify();
      }
    } finally {
      if (keepAlive !== null) clearInterval(keepAlive);
    }
  }

  private async finishJob(job: BackupJob, outcome: JobOutcome): Promise<void> {
    await this.withQueue(async (state) => {
      // The first matching entry is the one that ran: a duplicate queued
      // meanwhile was appended after it. None means a lock wiped the queue
      // while the job ran; leave it empty.
      const index = state.entries.findIndex((entry) => sameJob(entry.job, job));
      if (index === -1) return { state: null, value: undefined };
      const entries = [...state.entries];
      if (outcome === 'done') {
        entries.splice(index, 1);
        return { state: { entries, blocked: null }, value: undefined };
      }
      const attempts = entries[index]!.attempts + 1;
      entries[index] = { ...entries[index]!, attempts, retryAt: this.deps.now() + retryDelay(attempts) };
      return { state: { entries, blocked: 'readiness' in outcome ? outcome.readiness : state.blocked }, value: undefined };
    });
  }

  private checkReadiness(): Promise<RemoteReadiness> {
    if (this.deps.checkReadiness) return this.deps.checkReadiness();
    // The worker's own `fetch`, clock and `navigator.onLine`.
    return checkRemoteReadiness({ fetch: (url, init) => fetch(url, init), now: this.deps.now, isOnline: () => navigator.onLine });
  }

  private async runJob(job: BackupJob, vaultKey: VaultKeyRecord, passphrase: string): Promise<JobOutcome> {
    if (job.kind === 'vault-key') {
      const before = await readVaultKeyBackupStatus(this.deps.local, vaultKey.fingerprint);
      if (!job.force && !isVaultKeyBackupDue(before, this.deps.now())) return 'done';
      const run = await runVaultKeyBackup(vaultKey.container, passphrase, {
        now: this.deps.now,
        checkReadiness: () => this.checkReadiness(),
        ...this.deps.vaultKeyDeps,
      });
      if (run.status === 'blocked') return { retry: 'blocked', readiness: run.readiness };
      const saved = await recordVaultKeyBackupRun(this.deps.local, vaultKey.fingerprint, run);
      // Without quorum no key can be created here, and Android's setup keeps
      // retrying until it has one, so keep trying with backoff.
      return saved?.quorumReached ? 'done' : { retry: 'again' };
    }

    const keyDeps: KeyConsolidationDeps = {
      local: this.deps.local,
      now: this.deps.now,
      checkReadiness: () => this.checkReadiness(),
      onProgress: () => this.deps.notify(),
      ...this.deps.keyDeps,
    };
    const run: KeyConsolidationRun =
      job.kind === 'keys'
        ? await consolidateKeys(vaultKey, passphrase, keyDeps, { force: job.force })
        : await consolidateKey(vaultKey, passphrase, job.createdAt, keyDeps);
    return run.status === 'blocked' ? { retry: 'blocked', readiness: run.readiness } : 'done';
  }

  /** Everything the app shows about backups: public facts only. */
  async overview(vaultKey: VaultKeyRecord): Promise<BackupOverview> {
    const queue = parseQueue((await this.deps.session.get(BACKUP_QUEUE_KEY))[BACKUP_QUEUE_KEY]);
    const vaultKeyStatus = await readVaultKeyBackupStatus(this.deps.local, vaultKey.fingerprint);
    const keyStatus = await readKeyBackupStatus(this.deps.local, vaultKey.fingerprint);
    const running = this.running;
    return {
      sources: DEFAULT_BACKUP_SOURCES.map(({ id, label, type }) => ({ id, label, type })),
      activity: {
        running: running?.kind ?? null,
        runningKey: running?.kind === 'key' ? running.createdAt : null,
        waiting: Math.max(0, queue.entries.length - (running === null ? 0 : 1)),
        retryAt: earliestRetry(queue),
        blocked: queue.blocked,
      },
      vaultKey: {
        quorumReached: vaultKeyStatus?.quorumReached ?? false,
        lastRunAt: vaultKeyStatus?.lastRunAt ?? null,
        sources: vaultKeyStatus?.sources ?? {},
      },
      keys: { lastRunAt: keyStatus.lastRunAt, pending: keyStatus.pending.length, statuses: keyStatus.keys },
    };
  }
}
