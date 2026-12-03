/**
 * One Vault Key backup run (`runVaultKeyBackup`), mirroring Android's
 * `runVaultKeyBackup` and its callers: the clock check gates the run, every
 * source is tried in order, and quorum needs a relay and a Brave server.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import type { Event } from 'nostr-tools/pure';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vaultKeyBackupIdentity, type NostrIdentity } from '../../src/backup/identities.js';
import { ensureVaultKeyOnRelay } from '../../src/backup/nostr-vault-key-writer.js';
import {
  DEFAULT_BACKUP_SOURCES,
  runVaultKeyBackup,
  type VaultKeyBackupDeps,
} from '../../src/backup/vault-key-backup.js';
import { braveSyncCode } from '../../src/brave/sync-code.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { decodeVaultKeyEvent } from '../../src/nostr/backup-records.js';
import { FakeBraveServer } from '../brave/fake-brave-server.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const container = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;
const NOW = Date.UTC(2026, 11, 3, 6);
const goldenSeed = () => parseVaultKey(container, ENCRYPTED_FIXTURE_PASSPHRASE).seed;

type Outcome = 'present' | 'written' | 'failed' | 'throws';

/** Fake writers whose outcome is set per endpoint; records what they were given. */
function scripted(outcomes: Record<string, Outcome>) {
  const calls: Array<{ endpoint: string; secret: NostrIdentity | string }> = [];
  const outcome = async (endpoint: string, secret: NostrIdentity | string) => {
    // Copy the identity: the run wipes its private key when it ends.
    calls.push({ endpoint, secret: typeof secret === 'string' ? secret : { ...secret, privateKey: secret.privateKey.slice() } });
    const wanted = outcomes[endpoint] ?? 'present';
    if (wanted === 'throws') throw new Error('writer bug');
    return wanted === 'failed'
      ? { status: 'failed' as const, stage: 'write' as const, error: 'RelayRejectedError: no' }
      : { status: wanted };
  };
  const deps: VaultKeyBackupDeps = {
    now: () => NOW,
    checkReadiness: async () => 'ready',
    decryptSeed: () => goldenSeed(),
    // The Nostr writer names the source `relay`, the Brave writer `endpoint`.
    writeToRelay: async (relay, _c, identity) => ({ relay, ...(await outcome(relay, identity)) }),
    writeToBrave: async (endpoint, _c, syncCode) => ({ endpoint, ...(await outcome(endpoint, syncCode)) }),
  };
  return { calls, deps };
}

const [kbckp1, kbckp2, litesync1, litesync2] = DEFAULT_BACKUP_SOURCES.map((s) => s.endpoint) as [string, string, string, string];

describe('runVaultKeyBackup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists Android’s four default sources in its order', () => {
    expect(DEFAULT_BACKUP_SOURCES.map((s) => [s.id, s.type, s.endpoint])).toEqual([
      ['default-nostr-kbckp1', 'nostr-relay', 'wss://kbckp1.zentext.me'],
      ['default-nostr-kbckp2', 'nostr-relay', 'wss://kbckp2.nostr.box'],
      ['default-brave-zenten', 'brave-sync', 'https://litesync1.zentext.me/litesync'],
      ['default-brave-nostr-box', 'brave-sync', 'https://litesync2.nostr.box/litesync'],
    ]);
  });

  it('tries every source in order with the run’s backup identity and one Sync code', async () => {
    const f = scripted({});
    const progress: string[] = [];
    const run = await runVaultKeyBackup(container, ENCRYPTED_FIXTURE_PASSPHRASE, { ...f.deps, onProgress: (s, i, n) => progress.push(`${s.label} ${i}/${n}`) });
    expect(f.calls.map((c) => c.endpoint)).toEqual([kbckp1, kbckp2, litesync1, litesync2]);
    expect(progress).toEqual(['kbckp1 0/4', 'kbckp2 1/4', 'litesync1 2/4', 'litesync2 3/4']);

    const seed = goldenSeed();
    const identity = vaultKeyBackupIdentity(seed);
    const syncCode = braveSyncCode(seed, new Date(NOW));
    expect((f.calls[0]!.secret as NostrIdentity).pubkey).toBe(identity.pubkey);
    expect((f.calls[0]!.secret as NostrIdentity).privateKey).toEqual(identity.privateKey);
    expect(f.calls[2]!.secret).toBe(syncCode);
    expect(f.calls[3]!.secret).toBe(syncCode);
    expect(run).toEqual({
      status: 'completed',
      startedAt: NOW,
      relayQuorum: true,
      braveQuorum: true,
      quorumReached: true,
      sources: DEFAULT_BACKUP_SOURCES.map((s) => ({ sourceId: s.id, status: 'present' })),
    });
  });

  it.each<[string, Record<string, Outcome>, boolean, boolean]>([
    ['one relay and one Brave server', { [kbckp1]: 'failed', [litesync2]: 'failed' }, true, true],
    ['written and present alike', { [kbckp1]: 'written', [litesync1]: 'written' }, true, true],
    ['no relay', { [kbckp1]: 'failed', [kbckp2]: 'failed' }, false, true],
    ['no Brave server', { [litesync1]: 'failed', [litesync2]: 'throws' }, true, false],
    ['nothing', { [kbckp1]: 'failed', [kbckp2]: 'throws', [litesync1]: 'failed', [litesync2]: 'failed' }, false, false],
  ])('quorum with %s', async (_name, outcomes, relayQuorum, braveQuorum) => {
    const run = await runVaultKeyBackup(container, 'unused', scripted(outcomes).deps);
    expect(run).toMatchObject({ status: 'completed', relayQuorum, braveQuorum, quorumReached: relayQuorum && braveQuorum });
  });

  it('keeps going after a failed or throwing source, and reports each', async () => {
    const f = scripted({ [kbckp1]: 'throws', [kbckp2]: 'failed' });
    const run = await runVaultKeyBackup(container, 'unused', f.deps);
    expect(f.calls).toHaveLength(4);
    expect(run.status === 'completed' && run.sources.slice(0, 2)).toEqual([
      { sourceId: 'default-nostr-kbckp1', status: 'failed', stage: 'index', error: 'Error: writer bug' },
      { sourceId: 'default-nostr-kbckp2', status: 'failed', stage: 'write', error: 'RelayRejectedError: no' },
    ]);
  });

  it.each(['no-internet', 'device-time-incorrect'] as const)('stops before any secret or source when %s', async (readiness) => {
    const f = scripted({});
    const decryptSeed = vi.fn(() => goldenSeed());
    expect(await runVaultKeyBackup(container, 'unused', { ...f.deps, decryptSeed, checkReadiness: async () => readiness })).toEqual({
      status: 'blocked',
      readiness,
    });
    expect(decryptSeed).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
  });

  it('runs when the time sources are unreachable, as Android does', async () => {
    const f = scripted({});
    const run = await runVaultKeyBackup(container, 'unused', { ...f.deps, checkReadiness: async () => 'time-unverifiable' });
    expect(run.status).toBe('completed');
  });

  it('wipes the seed and the identity’s private key when the run ends', async () => {
    const seed = goldenSeed();
    let identity: NostrIdentity | undefined;
    await runVaultKeyBackup(container, 'unused', {
      ...scripted({}).deps,
      decryptSeed: () => seed,
      writeToRelay: async (relay, _c, id) => {
        identity = id;
        return { relay, status: 'present' };
      },
    });
    expect(seed.every((b) => b === 0)).toBe(true);
    expect(identity!.privateKey.every((b) => b === 0)).toBe(true);
  });

  it('throws on a wrong passphrase before contacting any source', async () => {
    const f = scripted({});
    const { decryptSeed: _real, ...withRealBcrypt } = f.deps;
    await expect(runVaultKeyBackup(container, 'not the passphrase', withRealBcrypt)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });

  it('end to end over fakes: an empty set of sources ends holding records Recover VaultKey reads', async () => {
    // Relays: the real Nostr writer over an in-memory relay.
    const relayEvents = new Map<string, Event[]>();
    const writeToRelay: VaultKeyBackupDeps['writeToRelay'] = (relay, text, identity) =>
      ensureVaultKeyOnRelay(relay, text, identity, {
        now: () => NOW,
        fetch: async (o) => (relayEvents.get(o.url) ?? []).filter((e) => o.authors.includes(e.pubkey) && e.kind === o.kind),
        publish: async (o) => void relayEvents.set(o.url, [...(relayEvents.get(o.url) ?? []), o.event]),
      });
    // Brave: the real writer and brave-sync-ts over one fake litesync per endpoint.
    const servers = new Map([litesync1, litesync2].map((e) => [e, new FakeBraveServer()]));
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => servers.get(String(url).replace(/\/command\/?.*$/, ''))!.fetch(url, init));

    const run = await runVaultKeyBackup(container, ENCRYPTED_FIXTURE_PASSPHRASE, {
      now: () => NOW,
      checkReadiness: async () => 'ready',
      writeToRelay,
    });
    expect(run).toMatchObject({ status: 'completed', quorumReached: true });
    expect(run.status === 'completed' && run.sources.map((s) => s.status)).toEqual(['written', 'written', 'written', 'written']);

    // Each relay holds one event that the backup identity decrypts to the container.
    const identity = vaultKeyBackupIdentity(goldenSeed());
    for (const relay of [kbckp1, kbckp2]) {
      const events = relayEvents.get(relay)!;
      expect(events).toHaveLength(1);
      expect(decodeVaultKeyEvent(events[0]!, identity)).toBe(container);
    }
    for (const server of servers.values()) expect(server.committed.length).toBeGreaterThan(0);

    // A second run finds every copy and writes nothing.
    const commits = [...servers.values()].map((s) => s.committed.length);
    const again = await runVaultKeyBackup(container, ENCRYPTED_FIXTURE_PASSPHRASE, { now: () => NOW, checkReadiness: async () => 'ready', writeToRelay });
    expect(again.status === 'completed' && again.sources.map((s) => s.status)).toEqual(['present', 'present', 'present', 'present']);
    expect([...servers.values()].map((s) => s.committed.length)).toEqual(commits);
    expect([kbckp1, kbckp2].map((r) => relayEvents.get(r)!.length)).toEqual([1, 1]);
  });
});
