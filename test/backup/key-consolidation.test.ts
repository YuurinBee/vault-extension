/**
 * The associated-key consolidation engine, against in-memory relays and Brave
 * Sync servers. Each case pins one of Android's `KeyConsolidationEngine` rules:
 * unknown is not missing, restore never overwrites, only a read-back counts,
 * the two phases, freshness, and the targeted run.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { beforeEach, describe, expect, it } from 'vitest';
import { keyIdentity, type NostrIdentity } from '../../src/backup/identities.js';
import { consolidateKey, consolidateKeys, type KeyConsolidationDeps } from '../../src/backup/key-consolidation.js';
import { DEFAULT_BACKUP_SOURCES } from '../../src/backup/vault-key-backup.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import {
  addAssociatedKey,
  listAssociatedKeys,
  readPendingLocalBackups,
  type AssociatedKeyRecord,
} from '../../src/storage/associated-keys.js';
import { KEY_BACKUP_FRESHNESS_MS, readKeyBackupStatus } from '../../src/storage/key-backup-status.js';
import type { VaultKeyRecord } from '../../src/storage/vault-key-record.js';
import { androidRecord } from '../nostr/android-records.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';
import { FakeSources, fixtureContainer } from './key-fixtures.js';

const vaultKey: VaultKeyRecord = {
  version: 1,
  container: decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64,
  fingerprint: cryptoVectors.vectors[0]!.sshFingerprint,
};
const PASSPHRASE = ENCRYPTED_FIXTURE_PASSPHRASE;
const NOW = Date.UTC(2026, 11, 3, 6);
// Decrypted once for the whole file: bcrypt takes seconds.
const goldenSeed = parseVaultKey(vaultKey.container, PASSPHRASE).seed.slice();
const [kbckp1, kbckp2, litesync1, litesync2] = DEFAULT_BACKUP_SOURCES.map((s) => s.endpoint) as [string, string, string, string];
const ALL = [kbckp1, kbckp2, litesync1, litesync2];
const ids = DEFAULT_BACKUP_SOURCES.map((s) => s.id);

const keyA: AssociatedKeyRecord = { version: 1, createdAt: 1_764_000_000_000_001, container: fixtureContainer(1), keyName: 'Laptop' };
const keyB: AssociatedKeyRecord = { version: 1, createdAt: 1_764_000_000_000_002, container: fixtureContainer(2), keyName: null };
const keyC: AssociatedKeyRecord = { version: 1, createdAt: 1_764_000_000_000_003, container: fixtureContainer(3), keyName: 'Server' };

let local: MemoryStorageArea;
let fake: FakeSources;
let now: number;
let readiness: 'ready' | 'no-internet';
/** Containers the session passphrase opens (the injected bcrypt check). */
let opening: Set<string>;
let identity: NostrIdentity;

function deps(): KeyConsolidationDeps {
  return {
    local,
    now: () => now,
    checkReadiness: async () => readiness,
    decryptSeed: () => goldenSeed.slice(),
    transport: fake.transport,
    opensWithPassphrase: () => (container) => opening.has(container),
  };
}

/** A relay copy of a key, written the way Android's BackupService writes it. */
function relayCopy(key: AssociatedKeyRecord, createdAtSeconds = 1_764_000_000) {
  const tags = [...(key.keyName ? [['label', key.keyName]] : []), ['d', String(key.createdAt)]];
  return androidRecord(identity, 37_802, tags, key.container, createdAtSeconds);
}

function braveCopy(key: AssociatedKeyRecord) {
  const id = String(key.createdAt);
  return { origin: `https://${id}.zenten/`, username: id, password: key.container, notes: key.keyName ? [{ value: `label:${key.keyName}` }] : [] };
}

async function statusOf(key: AssociatedKeyRecord) {
  return (await readKeyBackupStatus(local, vaultKey.fingerprint)).keys[String(key.createdAt)] ?? {};
}

beforeEach(() => {
  local = new MemoryStorageArea();
  fake = new FakeSources();
  now = NOW;
  readiness = 'ready';
  opening = new Set([keyA.container, keyB.container, keyC.container]);
  identity = keyIdentity(goldenSeed.slice());
});

describe('consolidateKeys (full run)', () => {
  it('writes every local key to every source, then confirms each by reading it back', async () => {
    await addAssociatedKey(local, keyA);
    await addAssociatedKey(local, keyB);
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toEqual({
      status: 'completed',
      restored: 0,
      writes: 8,
      failures: 0,
    });
    for (const key of [keyA, keyB]) {
      const status = await statusOf(key);
      for (const id of ids) expect(status[id]).toMatchObject({ state: 'present', lastSuccessAt: NOW, error: null });
    }
    const saved = await readKeyBackupStatus(local, vaultKey.fingerprint);
    expect(saved.pending).toEqual([]);
    expect(saved.lastRunAt).toBe(NOW);
    // The relay record carries the label tag; the Brave record the label note.
    expect(fake.relays.get(kbckp1)!.find((e) => e.tags.some((t) => t[1] === String(keyA.createdAt)))!.tags).toEqual([
      ['label', 'Laptop'],
      ['d', String(keyA.createdAt)],
    ]);
    expect(fake.brave.get(litesync1)!.find((e) => e.username === String(keyA.createdAt))!.notes).toEqual([{ value: 'label:Laptop' }]);
  });

  it('restores keys found remotely, never asks for their local backup, and repairs them on the other sources', async () => {
    fake.seedRelay(kbckp2, relayCopy(keyA));
    fake.seedBrave(litesync2, braveCopy(keyB));
    const result = await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    expect(result).toEqual({ status: 'completed', restored: 2, writes: 6, failures: 0 });
    expect((await listAssociatedKeys(local)).keys).toEqual([keyA, keyB]);
    expect(await readPendingLocalBackups(local)).toEqual([]);
    // keyA came from kbckp2 (source 2), and was still written to kbckp1 (source 1) in the same run.
    expect(fake.writes()).toContainEqual({ endpoint: kbckp1, id: String(keyA.createdAt) });
    expect(fake.writes()).not.toContainEqual({ endpoint: kbckp2, id: String(keyA.createdAt) });
    for (const key of [keyA, keyB]) for (const id of ids) expect((await statusOf(key))[id]?.state).toBe('present');
  });

  it('never overwrites a local key with a remote copy of the same ID', async () => {
    const local1 = { ...keyA, keyName: 'Local name' };
    await addAssociatedKey(local, local1);
    fake.seedRelay(kbckp1, relayCopy({ ...keyA, container: keyC.container, keyName: 'Remote name' }));
    expect((await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).status).toBe('completed');
    expect((await listAssociatedKeys(local)).keys).toEqual([local1]);
  });

  it('tries copies newest first and skips one that fails intake', async () => {
    fake.seedRelay(kbckp1, relayCopy({ ...keyA, keyName: 'Older' }, 1_000));
    // A newer record for the same ID on another relay, whose content is not a key.
    fake.seedRelay(kbckp2, androidRecord(identity, 37_802, [['d', String(keyA.createdAt)]], 'not a key', 2_000));
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toMatchObject({ restored: 1 });
    expect((await listAssociatedKeys(local)).keys).toEqual([{ ...keyA, keyName: 'Older' }]);
  });

  it('restores a Brave copy only when it opens with the session passphrase; a relay copy needs no such check', async () => {
    opening = new Set();
    fake.seedBrave(litesync1, braveCopy(keyB));
    fake.seedRelay(kbckp1, relayCopy(keyA));
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    expect((await listAssociatedKeys(local)).keys.map((k) => k.createdAt)).toEqual([keyA.createdAt]);
  });

  it('ignores records from another author and records under the Vault Key kind', async () => {
    const stranger = keyIdentity(new Uint8Array(32).fill(5));
    fake.seedRelay(kbckp1, androidRecord(stranger, 37_802, [['d', String(keyA.createdAt)]], keyA.container));
    fake.seedRelay(kbckp1, androidRecord(identity, 37_802, [['d', 'vaultkey']], keyA.container));
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toMatchObject({ restored: 0 });
  });

  it('treats a source it cannot read as unknown: never writes there, and still writes the others', async () => {
    await addAssociatedKey(local, keyA);
    fake.fail(kbckp1, { index: true });
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toMatchObject({ writes: 3, failures: 1 });
    expect(fake.writes().map((w) => w.endpoint)).toEqual([kbckp2, litesync1, litesync2]);
    expect((await statusOf(keyA))[ids[0]!]).toMatchObject({ state: 'unknown', error: 'unknown' });
    // As on Android, a failed index alone queues no retry.
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).pending).toEqual([]);
  });

  it('marks a failed write pending, and a write the source does not serve back as failed and pending', async () => {
    await addAssociatedKey(local, keyA);
    fake.fail(kbckp2, { write: true });
    fake.fail(litesync2, { dropWrites: true });
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toMatchObject({ writes: 3, failures: 2 });
    const status = await statusOf(keyA);
    expect(status[ids[1]!]).toMatchObject({ state: 'backup-failed', lastAttemptAt: NOW });
    expect(status[ids[3]!]).toMatchObject({ state: 'backup-failed', error: 'remote-rejected' });
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).pending.map((p) => p.sourceId).sort()).toEqual([ids[1], ids[3]].sort());
  });

  it('refuses a Brave write for a key that does not open with the session passphrase', async () => {
    await addAssociatedKey(local, keyA);
    opening = new Set();
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    expect(fake.writes().map((w) => w.endpoint)).toEqual([kbckp1, kbckp2]);
    expect((await statusOf(keyA))[ids[2]!]?.state).toBe('backup-failed');
  });

  it('skips a run while the last one is fresh and nothing is pending, unless forced', async () => {
    await addAssociatedKey(local, keyA);
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    fake.calls.length = 0;
    now = NOW + KEY_BACKUP_FRESHNESS_MS - 1;
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toEqual({ status: 'skipped' });
    expect(fake.calls).toEqual([]);
    expect((await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: true })).status).toBe('completed');
    // The forced run is now the last run; an hour after it, a run is due again.
    now += KEY_BACKUP_FRESHNESS_MS;
    expect((await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).status).toBe('completed');
  });

  it('runs again before the hour is up while a write is pending', async () => {
    await addAssociatedKey(local, keyA);
    fake.fail(kbckp1, { write: true });
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    fake.fail(kbckp1, {});
    now = NOW + 1;
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false })).toMatchObject({ writes: 1, failures: 0 });
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).pending).toEqual([]);
  });

  it('contacts nothing when the clock and network check blocks', async () => {
    readiness = 'no-internet';
    await addAssociatedKey(local, keyA);
    expect(await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: true })).toEqual({ status: 'blocked', readiness: 'no-internet' });
    expect(fake.calls).toEqual([]);
  });

  it('uses the Vault Key’s own identity for relay records, not the vkbckp one', async () => {
    await addAssociatedKey(local, keyA);
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    expect(new Set(fake.relays.get(kbckp1)!.map((e) => e.pubkey))).toEqual(new Set([identity.pubkey]));
  });
});

describe('consolidateKey (targeted run)', () => {
  it('writes one key to the sources that lack it and leaves other keys alone', async () => {
    await addAssociatedKey(local, keyA);
    await addAssociatedKey(local, keyB);
    fake.seedRelay(kbckp1, relayCopy(keyA));
    expect(await consolidateKey(vaultKey, PASSPHRASE, keyA.createdAt, deps())).toEqual({
      status: 'completed',
      restored: 0,
      writes: 3,
      failures: 0,
    });
    expect(fake.writes().every((w) => w.id === String(keyA.createdAt))).toBe(true);
    expect(await statusOf(keyB)).toEqual({});
    // A targeted run does not count as the full run for freshness.
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).lastRunAt).toBeNull();
  });

  it('records an unreadable source as unknown without a pending retry, and a lost write as pending', async () => {
    await addAssociatedKey(local, keyA);
    fake.fail(kbckp1, { index: true });
    fake.fail(litesync1, { dropWrites: true });
    expect(await consolidateKey(vaultKey, PASSPHRASE, keyA.createdAt, deps())).toMatchObject({ writes: 3, failures: 2 });
    const status = await statusOf(keyA);
    expect(status[ids[0]!]?.state).toBe('unknown');
    expect(status[ids[2]!]?.state).toBe('backup-failed');
    expect((await readKeyBackupStatus(local, vaultKey.fingerprint)).pending.map((p) => p.sourceId)).toEqual([ids[2]]);
  });

  it('answers key-not-found for a key that is not stored', async () => {
    expect(await consolidateKey(vaultKey, PASSPHRASE, keyA.createdAt, deps())).toEqual({ status: 'key-not-found' });
  });
});

describe('the restored inventory', () => {
  it('re-states earlier sources for keys restored by later ones', async () => {
    // keyA exists only on litesync2 (the last source); kbckp1 holds nothing.
    fake.seedBrave(litesync2, braveCopy(keyA));
    fake.fail(kbckp2, { index: true });
    await consolidateKeys(vaultKey, PASSPHRASE, deps(), { force: false });
    const status = await statusOf(keyA);
    expect(status[ids[0]!]?.state).toBe('present'); // missing in phase 1, then written and read back
    expect(status[ids[1]!]?.state).toBe('unknown'); // unreadable: never written
    expect(ALL.length).toBe(4);
  });
});
