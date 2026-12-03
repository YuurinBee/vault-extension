/**
 * The backup runner: which jobs follow a session, one job at a time, merging,
 * the lock rule, retries with backoff, and resuming after the worker stops.
 * The engines run for real over in-memory sources; only bcrypt and the
 * network are replaced.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_QUEUE_KEY,
  BackupRunner,
  RESUME_AFTER_MS,
  retryDelay,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  type BackupRunnerDeps,
} from '../../src/backup/backup-runner.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import { addAssociatedKey } from '../../src/storage/associated-keys.js';
import { readKeyBackupStatus } from '../../src/storage/key-backup-status.js';
import { readVaultKeyBackupStatus } from '../../src/storage/vault-key-backup-status.js';
import type { VaultKeyRecord } from '../../src/storage/vault-key-record.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';
import { FakeSources, fixtureContainer } from './key-fixtures.js';

const vaultKey: VaultKeyRecord = {
  version: 1,
  container: decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64,
  fingerprint: cryptoVectors.vectors[0]!.sshFingerprint,
};
const goldenSeed = parseVaultKey(vaultKey.container, ENCRYPTED_FIXTURE_PASSPHRASE).seed.slice();
const NOW = Date.UTC(2026, 11, 3, 6);
const key = { version: 1 as const, createdAt: 1_764_000_000_000_001, container: fixtureContainer(1), keyName: 'Laptop' };

let local: MemoryStorageArea;
let session: MemoryStorageArea;
let fake: FakeSources;
let now: number;
let unlocked: boolean;
let readiness: 'ready' | 'no-internet';
/** Per endpoint: what the Vault Key writers answer. */
let vaultKeyOutcome: Record<string, 'present' | 'failed'>;
let wakes: Array<number | null>;
let order: string[];

function runnerDeps(): BackupRunnerDeps {
  return {
    local,
    session,
    now: () => now,
    secrets: async () => (unlocked ? { passphrase: ENCRYPTED_FIXTURE_PASSPHRASE, vaultKey } : null),
    scheduleWake: async (at) => void wakes.push(at),
    cancelWake: async () => void wakes.push(null),
    notify: () => undefined,
    checkReadiness: async () => readiness,
    vaultKeyDeps: {
      decryptSeed: () => goldenSeed.slice(),
      writeToRelay: async (relay) => {
        order.push(`vault-key ${relay}`);
        return vaultKeyOutcome[relay] === 'failed' ? { relay, status: 'failed', stage: 'index', error: 'x' } : { relay, status: 'present' };
      },
      writeToBrave: async (endpoint) => {
        order.push(`vault-key ${endpoint}`);
        return vaultKeyOutcome[endpoint] === 'failed'
          ? { endpoint, status: 'failed', stage: 'index', error: 'x' }
          : { endpoint, status: 'present' };
      },
    },
    keyDeps: {
      decryptSeed: () => goldenSeed.slice(),
      transport: fake.transport,
      opensWithPassphrase: () => () => true,
    },
  };
}

type StoredQueue = { entries: Array<{ job: unknown; attempts: number; retryAt: number | null }>; blocked: string | null };
const queue = async () => (await session.get(BACKUP_QUEUE_KEY))[BACKUP_QUEUE_KEY] as StoredQueue | undefined;
const jobs = async () => (await queue())?.entries.map((e) => e.job);
/** A stored queue, as a worker would have left it. */
const stored = (...queued: unknown[]) => ({ [BACKUP_QUEUE_KEY]: { entries: queued.map((job) => ({ job, attempts: 0, retryAt: null })), blocked: null } });

/** Lets queued work run to completion. */
async function settle(runner: BackupRunner) {
  await runner.resume();
}

beforeEach(() => {
  local = new MemoryStorageArea();
  session = new MemoryStorageArea();
  fake = new FakeSources();
  now = NOW;
  unlocked = true;
  readiness = 'ready';
  vaultKeyOutcome = {};
  wakes = [];
  order = [];
});

describe('BackupRunner', () => {
  it('after setup: backs up the Vault Key to quorum, then runs the full key cycle', async () => {
    await addAssociatedKey(local, key);
    const runner = new BackupRunner(runnerDeps());
    await runner.onUnlocked('import');
    await settle(runner);
    expect((await readVaultKeyBackupStatus(local, vaultKey.fingerprint))?.quorumReached).toBe(true);
    const keys = await readKeyBackupStatus(local, vaultKey.fingerprint);
    expect(keys.lastRunAt).toBe(NOW);
    expect(Object.values(keys.keys[String(key.createdAt)]!).every((s) => s.state === 'present')).toBe(true);
    // The Vault Key job tried all four sources.
    expect(order).toHaveLength(4);
    expect(await jobs()).toEqual([]);
    expect(wakes.at(-1)).toBeNull();
  });

  it('after a plain unlock, applies freshness: nothing runs when both cycles are recent', async () => {
    const runner = new BackupRunner(runnerDeps());
    await runner.onUnlocked('import');
    await settle(runner);
    order = [];
    fake.calls.length = 0;
    now = NOW + 60_000;
    await runner.onUnlocked('unlock');
    await settle(runner);
    expect(order).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('queues nothing while locked, and drops the queue when the session locks', async () => {
    unlocked = false;
    const runner = new BackupRunner(runnerDeps());
    await runner.enqueue([{ kind: 'keys', force: true }]);
    expect(await queue()).toBeUndefined();

    unlocked = true;
    await session.set(stored({ kind: 'keys', force: true }));
    unlocked = false;
    await settle(runner);
    expect(await queue()).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  it('merges a waiting job into one, keeping force', async () => {
    // A queue that already holds a job, as if a request arrived earlier.
    await session.set(stored({ kind: 'keys', force: false }));
    // Keep the jobs from completing, so the merged queue stays observable.
    readiness = 'no-internet';
    await addAssociatedKey(local, key);
    const runner = new BackupRunner(runnerDeps());
    const one = { kind: 'key' as const, createdAt: key.createdAt };
    await runner.enqueue([{ kind: 'vault-key', force: false }, { kind: 'keys', force: true }, one, one]);
    await settle(runner);
    expect(await jobs()).toEqual([{ kind: 'keys', force: true }, { kind: 'vault-key', force: false }, one]);
  });

  it('retries a blocked job with backoff, keeps it first, and says why', async () => {
    readiness = 'no-internet';
    const runner = new BackupRunner(runnerDeps());
    await runner.enqueue([{ kind: 'keys', force: true }]);
    await settle(runner);
    expect(await queue()).toEqual({
      entries: [{ job: { kind: 'keys', force: true }, attempts: 1, retryAt: NOW + RETRY_BASE_MS }],
      blocked: 'no-internet',
    });
    expect(wakes.at(-1)).toBe(NOW + RETRY_BASE_MS);
    expect((await runner.overview(vaultKey)).activity).toMatchObject({ blocked: 'no-internet', retryAt: NOW + RETRY_BASE_MS });

    // Waking early changes nothing; waking on time retries.
    await settle(runner);
    expect((await queue())?.entries[0]?.attempts).toBe(1);
    readiness = 'ready';
    now = NOW + RETRY_BASE_MS;
    await settle(runner);
    expect(await queue()).toEqual({ entries: [], blocked: null });
  });

  it('keeps retrying the Vault Key job while it has no quorum', async () => {
    vaultKeyOutcome = { 'https://litesync1.zentext.me/litesync': 'failed', 'https://litesync2.nostr.box/litesync': 'failed' };
    const runner = new BackupRunner(runnerDeps());
    await runner.enqueue([{ kind: 'vault-key', force: true }]);
    await settle(runner);
    expect(await queue()).toMatchObject({ entries: [{ attempts: 1 }], blocked: null });
    vaultKeyOutcome = {};
    now += RETRY_BASE_MS;
    await settle(runner);
    expect((await readVaultKeyBackupStatus(local, vaultKey.fingerprint))?.quorumReached).toBe(true);
    expect(await jobs()).toEqual([]);
  });

  it('new work from the user skips the remaining backoff', async () => {
    readiness = 'no-internet';
    const runner = new BackupRunner(runnerDeps());
    await runner.enqueue([{ kind: 'keys', force: true }]);
    await settle(runner);
    readiness = 'ready';
    await runner.enqueue([{ kind: 'keys', force: true }]);
    await settle(runner);
    expect(await jobs()).toEqual([]);
  });

  it('arms a resume alarm while a job runs, and a fresh runner picks the queue up after the worker stopped', async () => {
    await addAssociatedKey(local, key);
    // A queue left behind by a stopped worker.
    await session.set(stored({ kind: 'key', createdAt: key.createdAt }));
    const restarted = new BackupRunner(runnerDeps());
    await restarted.resume();
    expect(wakes[0]).toBe(NOW + RESUME_AFTER_MS);
    expect(fake.writes()).toHaveLength(4);
    expect(await jobs()).toEqual([]);
  });

  it('retries a job that throws', async () => {
    const runner = new BackupRunner({ ...runnerDeps(), keyDeps: { ...runnerDeps().keyDeps, decryptSeed: () => { throw new Error('boom'); } } });
    await addAssociatedKey(local, key);
    await runner.enqueue([{ kind: 'key', createdAt: key.createdAt }]);
    await settle(runner);
    expect(await queue()).toMatchObject({ entries: [{ attempts: 1, retryAt: NOW + RETRY_BASE_MS }] });
  });

  it('runs key jobs while the Vault Key job waits out its backoff for quorum', async () => {
    vaultKeyOutcome = { 'https://litesync1.zentext.me/litesync': 'failed', 'https://litesync2.nostr.box/litesync': 'failed' };
    await addAssociatedKey(local, key);
    const runner = new BackupRunner(runnerDeps());
    await runner.onUnlocked('import');
    await settle(runner);
    expect(await jobs()).toEqual([{ kind: 'vault-key', force: true }]);
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).lastRunAt).toBe(NOW);
    expect(wakes.at(-1)).toBe(NOW + RETRY_BASE_MS);
  });

  it('doubles the backoff up to 15 minutes', () => {
    expect([1, 2, 3, 5, 6, 20].map(retryDelay)).toEqual([30_000, 60_000, 120_000, 480_000, RETRY_MAX_MS, RETRY_MAX_MS]);
  });

  it('reports the default sources and public status only', async () => {
    const runner = new BackupRunner(runnerDeps());
    const overview = await runner.overview(vaultKey);
    expect(overview.sources.map((s) => s.label)).toEqual(['kbckp1', 'kbckp2', 'litesync1', 'litesync2']);
    expect(overview.vaultKey).toEqual({ quorumReached: false, lastRunAt: null, sources: {} });
    expect(overview.activity).toEqual({ running: null, runningKey: null, waiting: 0, retryAt: null, blocked: null });
  });
});
