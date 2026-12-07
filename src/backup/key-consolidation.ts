/**
 * Reconciles the stored associated keys with their remote copies: Android's
 * `KeyConsolidationEngine.consolidate` and `consolidateKey`
 * (`domain/KeyConsolidationEngine.kt` in `vault-kotlin`). The Vault Key record
 * is never touched here; it has its own run (`vault-key-backup.ts`).
 *
 * Rules, as on Android:
 * 1. **Unknown is not missing.** A source is written to only after its own
 *    index succeeded and proved the record absent. A failed index is
 *    `unknown`, never `missing`.
 * 2. **Restore never overwrites.** A remote key is stored only when no local
 *    key has its ID; the newest copy that passes intake wins.
 * 3. **Only a read-back counts.** An acknowledged write becomes `present` only
 *    once the source serves it back; otherwise it is a failure to retry.
 * 4. **Runs never overlap.** The caller (`backup-runner.ts`) runs one job at a
 *    time, as Android's `operationMutex` does.
 *
 * The full run has two phases that never interleave: phase 1 indexes every
 * source and restores keys missing locally; phase 2 writes the now-complete
 * local set into the gaps phase 1 found, then reads each source back once. A
 * key restored from one source is therefore repaired on the others in the
 * same run.
 *
 * Status is saved after each source, so a run cut short by the worker
 * stopping leaves an accurate picture up to that point, and pending writes
 * make the next run due.
 */
import { keyIdentity, type NostrIdentity } from './identities.js';
import { errorCategory, ReadBackMismatchError } from './error-category.js';
import {
  braveKeySource,
  nostrKeySource,
  passphraseChecker,
  type KeyBackupSource,
  type KeyRunContext,
  type SourceIndex,
  type SourceTransport,
} from './key-backup-sources.js';
import { blocksRemoteWork, type RemoteReadiness } from './remote-readiness.js';
import { DEFAULT_BACKUP_SOURCES, type BackupSource } from './vault-key-backup.js';
import { braveSyncCode } from '../brave/sync-code.js';
import { parseVaultKey } from '../crypto/ssh-key.js';
import type { StorageArea } from '../storage/area.js';
import { addAssociatedKey, listAssociatedKeys, readAssociatedKey, type AssociatedKeyRecord } from '../storage/associated-keys.js';
import {
  isKeyBackupDue,
  readKeyBackupStatus,
  writeKeyBackupStatus,
  type KeyBackupStatus,
  type KeySourceState,
} from '../storage/key-backup-status.js';
import type { VaultKeyRecord } from '../storage/vault-key-record.js';

export type KeyConsolidationRun =
  /** The clock and network check proved remote work unsafe; nothing was decrypted or contacted. */
  | { status: 'blocked'; readiness: Extract<RemoteReadiness, 'no-internet' | 'device-time-incorrect'> }
  /** A full run that was not forced found the last one fresh and nothing pending. */
  | { status: 'skipped' }
  /** The targeted key no longer exists locally. */
  | { status: 'key-not-found' }
  /** Android's `ConsolidationResult`. */
  | { status: 'completed'; restored: number; writes: number; failures: number };

export interface KeyConsolidationDeps {
  local: StorageArea;
  now(): number;
  checkReadiness(): Promise<RemoteReadiness>;
  sources?: readonly BackupSource[];
  /** Tests skip bcrypt; production decrypts the Vault Key with meltify. */
  decryptSeed?(container: string, passphrase: string): Uint8Array;
  /** Tests replace the network; production uses the real transports. */
  transport?: SourceTransport;
  /** Tests replace the per-run passphrase check; production decrypts each key once. */
  opensWithPassphrase?(passphrase: string): (container: string) => boolean;
  /** Called after each saved status change, so pages can follow progress. */
  onProgress?(): void;
}

/** States that record a write attempt time (Android's `WRITE_ATTEMPT_STATES`). */
const WRITE_ATTEMPT_STATES = new Set<KeySourceState>(['backing-up', 'backup-failed', 'write-confirmed']);

/**
 * The run's working copy of the saved status, with Android's named status
 * writers (`markPresent`, `markMissing`, …). Changes are saved by `flush`.
 */
class StatusBook {
  constructor(
    private readonly status: KeyBackupStatus,
    private readonly deps: KeyConsolidationDeps,
  ) {}

  /** Android's `setStatus`: keeps the timestamps the new state does not set. */
  private set(
    id: string,
    source: BackupSource,
    state: KeySourceState,
    options: { checked?: boolean; successful?: boolean; error?: unknown } = {},
  ): void {
    const now = this.deps.now();
    const previous = this.status.keys[id]?.[source.id];
    this.status.keys[id] = {
      ...this.status.keys[id],
      [source.id]: {
        state,
        lastCheckedAt: options.checked ? now : (previous?.lastCheckedAt ?? null),
        lastSuccessAt: options.successful ? now : (previous?.lastSuccessAt ?? null),
        lastAttemptAt: WRITE_ATTEMPT_STATES.has(state) ? now : (previous?.lastAttemptAt ?? null),
        error: options.error === undefined || options.error === null ? null : errorCategory(options.error),
      },
    };
  }

  private clearPending(id: string, source: BackupSource): void {
    this.status.pending = this.status.pending.filter((p) => !(p.keyId === id && p.sourceId === source.id));
  }

  /** Queues the pair for the next run (Android's `markPendingRetry`). */
  pending(id: string, source: BackupSource): void {
    this.clearPending(id, source);
    this.status.pending.push({ keyId: id, sourceId: source.id, lastAttemptAt: this.deps.now() });
  }

  checking(id: string, source: BackupSource): void {
    this.set(id, source, 'checking');
  }

  backingUp(id: string, source: BackupSource, checked = false): void {
    this.set(id, source, 'backing-up', { checked });
  }

  /** Confirmed stored by this run's own work: a success time, and any pending retry cleared. */
  present(id: string, source: BackupSource): void {
    this.set(id, source, 'present', { checked: true, successful: true });
    this.clearPending(id, source);
  }

  /** Merely seen in an index: no success time, pending retries left alone. */
  indexedPresent(id: string, source: BackupSource): void {
    this.set(id, source, 'present', { checked: true });
  }

  missing(id: string, source: BackupSource): void {
    this.set(id, source, 'missing', { checked: true });
  }

  indexed(id: string, source: BackupSource, present: boolean): void {
    if (present) this.indexedPresent(id, source);
    else this.missing(id, source);
  }

  writeConfirmed(id: string, source: BackupSource): void {
    this.set(id, source, 'write-confirmed', { successful: true });
    this.clearPending(id, source);
  }

  writeFailed(id: string, source: BackupSource, error: unknown, checked = false): void {
    this.set(id, source, 'backup-failed', { checked, error });
  }

  /** The source could not be read conclusively, so absence must not be assumed. */
  unknown(id: string, source: BackupSource, error: unknown): void {
    this.set(id, source, 'unknown', { checked: true, error });
  }

  finished(): void {
    this.status.lastRunAt = this.deps.now();
  }

  async flush(): Promise<void> {
    await writeKeyBackupStatus(this.deps.local, this.status);
    this.deps.onProgress?.();
  }
}

class Tally {
  restored = 0;
  writes = 0;
  failures = 0;
  result(): KeyConsolidationRun {
    return { status: 'completed', restored: this.restored, writes: this.writes, failures: this.failures };
  }
}

/** Stored keys by backup ID, in creation order (Android's `associatedKeyInventory`). */
async function inventory(local: StorageArea): Promise<Map<string, AssociatedKeyRecord>> {
  const { keys } = await listAssociatedKeys(local);
  return new Map(keys.map((key) => [String(key.createdAt), key]));
}

interface Run {
  sources: KeyBackupSource[];
  /** Wipes the run's secrets. */
  close(): void;
}

/** Derives the run's secrets from one decryption and builds one instance per source. */
function openRun(vaultKey: VaultKeyRecord, passphrase: string, deps: KeyConsolidationDeps, startedAt: number): Run {
  const seed = deps.decryptSeed?.(vaultKey.container, passphrase) ?? parseVaultKey(vaultKey.container, passphrase).seed;
  let identity: NostrIdentity;
  let syncCode: string;
  try {
    identity = keyIdentity(seed);
    // One Sync code per run, dated from its start, as Android's run context.
    syncCode = braveSyncCode(seed, new Date(startedAt));
  } finally {
    seed.fill(0);
  }
  const context: KeyRunContext = {
    passphrase,
    keyIdentity: identity,
    syncCode,
    now: deps.now,
    opensWithPassphrase: (deps.opensWithPassphrase ?? passphraseChecker)(passphrase),
  };
  const sources = (deps.sources ?? DEFAULT_BACKUP_SOURCES).map((source) =>
    source.type === 'nostr-relay' ? nostrKeySource(source, context, deps.transport) : braveKeySource(source, context, deps.transport),
  );
  return { sources, close: () => identity.privateKey.fill(0) };
}

async function readiness(deps: KeyConsolidationDeps): Promise<KeyConsolidationRun | null> {
  const result = await deps.checkReadiness();
  return blocksRemoteWork(result) ? { status: 'blocked', readiness: result as 'no-internet' | 'device-time-incorrect' } : null;
}

/**
 * The full run (`consolidate`). Not forced, it is skipped while the last run
 * is under an hour old and nothing is pending.
 *
 * @param passphrase the unlocked session's passphrase; it must open the Vault Key.
 */
export async function consolidateKeys(
  vaultKey: VaultKeyRecord,
  passphrase: string,
  deps: KeyConsolidationDeps,
  options: { force: boolean },
): Promise<KeyConsolidationRun> {
  const status = await readKeyBackupStatus(deps.local, vaultKey.fingerprint);
  if (!options.force && !isKeyBackupDue(status, deps.now())) return { status: 'skipped' };
  const blocked = await readiness(deps);
  if (blocked) return blocked;

  const book = new StatusBook(status, deps);
  const tally = new Tally();
  const run = openRun(vaultKey, passphrase, deps, deps.now());
  try {
    // Phase 1: index every source and restore keys missing locally.
    const snapshots = new Map<string, { index: SourceIndex } | { error: unknown }>();
    for (const source of run.sources) {
      const knownBefore = [...(await inventory(deps.local)).keys()];
      for (const id of knownBefore) book.checking(id, source.source);
      try {
        const index = await source.index();
        snapshots.set(source.source.id, { index });
        for (const id of knownBefore) book.indexed(id, source.source, index.ids.has(id));
        await restoreMissing(source, index, new Set(knownBefore), book, tally, deps);
      } catch (error) {
        tally.failures += 1;
        snapshots.set(source.source.id, { error });
        for (const id of knownBefore) book.unknown(id, source.source, error);
      }
      await book.flush();
    }

    // Keys restored late in phase 1 were unknown when earlier sources were
    // indexed, so every status is stated again from the snapshots.
    const restoredInventory = [...(await inventory(deps.local)).keys()];
    for (const source of run.sources) {
      const snapshot = snapshots.get(source.source.id)!;
      for (const id of restoredInventory) {
        if ('index' in snapshot) book.indexed(id, source.source, snapshot.index.ids.has(id));
        else book.unknown(id, source.source, snapshot.error);
      }
    }
    await book.flush();

    // Phase 2: write the gaps, then read each source back once. A source
    // whose index failed is skipped: absence was not proven there.
    for (const source of run.sources) {
      const snapshot = snapshots.get(source.source.id)!;
      if ('index' in snapshot) await repairSource(source, snapshot.index, book, tally, deps);
    }
    book.finished();
    await book.flush();
    return tally.result();
  } finally {
    run.close();
  }
}

/** Saves remote keys absent locally, trying each key's copies newest first. Never overwrites. */
async function restoreMissing(
  source: KeyBackupSource,
  index: SourceIndex,
  knownIds: Set<string>,
  book: StatusBook,
  tally: Tally,
  deps: KeyConsolidationDeps,
): Promise<void> {
  for (const id of index.ids) {
    if (knownIds.has(id)) continue;
    let restored: AssociatedKeyRecord | null = null;
    for (const candidate of index.candidates.get(id) ?? []) {
      try {
        restored = await candidate.restore();
        break;
      } catch {
        // A damaged or foreign copy never stops the next one.
      }
    }
    if (restored === null) continue;
    try {
      // Restored keys skip the mandatory local backup and the 99-key ceiling, as on Android.
      await addAssociatedKey(deps.local, restored);
    } catch {
      // A key with this ID appeared meanwhile; the local one is kept.
      continue;
    }
    tally.restored += 1;
    book.indexedPresent(id, source.source);
  }
}

/** Phase 2 for one source (Android's `repairSource` and `verifySourceAfterWrites`). */
async function repairSource(
  source: KeyBackupSource,
  snapshot: SourceIndex,
  book: StatusBook,
  tally: Tally,
  deps: KeyConsolidationDeps,
): Promise<void> {
  const keys = await inventory(deps.local);
  const acknowledged = new Set<string>();
  const failed = new Set<string>();
  for (const [id, key] of keys) {
    if (snapshot.ids.has(id)) continue;
    book.backingUp(id, source.source);
    try {
      await source.write(key);
      tally.writes += 1;
      acknowledged.add(id);
      book.writeConfirmed(id, source.source);
    } catch (error) {
      tally.failures += 1;
      failed.add(id);
      book.writeFailed(id, source.source, error);
      book.pending(id, source.source);
    }
  }
  await book.flush();

  try {
    const verified = await source.index();
    for (const id of keys.keys()) {
      if (verified.ids.has(id)) book.present(id, source.source);
      else if (failed.has(id)) {
        // The write failure and its pending entry stand.
      } else if (acknowledged.has(id)) {
        // Accepted but not served back: not a backup.
        tally.failures += 1;
        book.writeFailed(id, source.source, new ReadBackMismatchError(), true);
        book.pending(id, source.source);
      } else {
        // In the phase-1 snapshot but gone before the read-back.
        book.missing(id, source.source);
        book.pending(id, source.source);
      }
    }
  } catch (error) {
    // The writes were acknowledged but cannot be confirmed, so they stay retryable.
    tally.failures += 1;
    for (const id of acknowledged) {
      book.unknown(id, source.source, error);
      book.pending(id, source.source);
    }
  }
  await book.flush();
}

/**
 * The targeted run for one key (`consolidateKey`): after creating a key, or
 * the user's "Consolidate Backup" on its details. Restores nothing and changes no
 * other key's status. A failed index records `unknown` without a pending
 * entry, as on Android: the key may already be stored there, and the next
 * full run checks again.
 */
export async function consolidateKey(
  vaultKey: VaultKeyRecord,
  passphrase: string,
  createdAt: number,
  deps: KeyConsolidationDeps,
): Promise<KeyConsolidationRun> {
  const key = await readAssociatedKey(deps.local, createdAt);
  if (key === null) return { status: 'key-not-found' };
  const blocked = await readiness(deps);
  if (blocked) return blocked;

  const id = String(createdAt);
  const book = new StatusBook(await readKeyBackupStatus(deps.local, vaultKey.fingerprint), deps);
  const tally = new Tally();
  const run = openRun(vaultKey, passphrase, deps, deps.now());
  try {
    for (const source of run.sources) {
      await ensureKeyAtSource(source, id, key, book, tally);
      await book.flush();
    }
    return tally.result();
  } finally {
    run.close();
  }
}

/** Android's `ensureKeyAtSource` and `verifyKeyWrite`. */
async function ensureKeyAtSource(source: KeyBackupSource, id: string, key: AssociatedKeyRecord, book: StatusBook, tally: Tally): Promise<void> {
  book.checking(id, source.source);
  let index: SourceIndex;
  try {
    index = await source.index();
  } catch (error) {
    tally.failures += 1;
    book.unknown(id, source.source, error);
    return;
  }
  if (index.ids.has(id)) {
    book.present(id, source.source);
    return;
  }

  book.backingUp(id, source.source, true);
  try {
    await source.write(key);
  } catch (error) {
    tally.failures += 1;
    book.writeFailed(id, source.source, error);
    book.pending(id, source.source);
    return;
  }
  tally.writes += 1;
  book.writeConfirmed(id, source.source);

  try {
    if ((await source.index()).ids.has(id)) {
      book.present(id, source.source);
    } else {
      tally.failures += 1;
      book.writeFailed(id, source.source, new ReadBackMismatchError(), true);
      book.pending(id, source.source);
    }
  } catch (error) {
    tally.failures += 1;
    book.unknown(id, source.source, error);
    book.pending(id, source.source);
  }
}
