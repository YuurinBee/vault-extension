/**
 * One relay's Vault Key step, following `KeyConsolidationEngine.ensureVaultKeyAtSource`:
 * an existing record is never replaced, a failed check never leads to a write,
 * and only a record the relay serves back counts.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { finalizeEvent, verifyEvent, type Event } from 'nostr-tools/pure';
import { afterAll, describe, expect, it } from 'vitest';
import { vaultKeyBackupIdentity } from '../../src/backup/identities.js';
import { ensureVaultKeyOnRelay } from '../../src/backup/nostr-vault-key-writer.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { decodeVaultKeyEvent } from '../../src/nostr/backup-records.js';
import type { RelayFetchOptions } from '../../src/nostr/relay-fetch.js';
import type { RelayPublishOptions } from '../../src/nostr/relay-publish.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const RELAY = 'wss://relay.test';
const NOW = Date.UTC(2026, 11, 3, 6, 0, 0, 750);
const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;
const seed = parseVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE).seed;
const identity = vaultKeyBackupIdentity(seed);

afterAll(() => {
  seed.fill(0);
  identity.privateKey.fill(0);
});

/** A relay that stores what is published, with scriptable failures. */
function fakeRelay(options: { stored?: Event[]; failFetch?: number[]; failPublish?: boolean; dropWrites?: boolean } = {}) {
  const stored = [...(options.stored ?? [])];
  const fetches: RelayFetchOptions[] = [];
  const published: Event[] = [];
  let fetchCount = 0;
  return {
    stored,
    fetches,
    published,
    deps: {
      now: () => NOW,
      fetch: async (o: RelayFetchOptions) => {
        fetches.push(o);
        fetchCount++;
        if (options.failFetch?.includes(fetchCount)) throw new Error('relay unreachable');
        return stored.filter((e) => o.authors.includes(e.pubkey) && e.kind === o.kind).map((e) => JSON.parse(JSON.stringify(e)) as Event);
      },
      publish: async (o: RelayPublishOptions) => {
        published.push(o.event);
        if (options.failPublish) throw new Error('relay rejected');
        if (!options.dropWrites) stored.push(o.event);
      },
    },
  };
}

/** A record Android would have written earlier. */
const androidCopy = finalizeEvent(
  { kind: 37_801, tags: [['d', 'vaultkey']], content: 'android-ciphertext', created_at: 1_700_000_000 },
  identity.privateKey,
);

describe('ensureVaultKeyOnRelay', () => {
  it('writes nothing when the relay already holds a Vault Key record', async () => {
    const relay = fakeRelay({ stored: [androidCopy] });
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toEqual({ relay: RELAY, status: 'present' });
    expect(relay.published).toEqual([]);
  });

  it('asks for kind 37801 by the backup identity, authenticating as it', async () => {
    const relay = fakeRelay({ stored: [androidCopy] });
    await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps);
    expect(relay.fetches[0]).toMatchObject({ url: RELAY, authors: [identity.pubkey], kind: 37_801 });
    expect(relay.fetches[0]!.authPrivateKey).toBe(identity.privateKey);
  });

  it('writes, then confirms by reading back, when the relay has no record', async () => {
    const relay = fakeRelay();
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toEqual({ relay: RELAY, status: 'written' });
    expect(relay.published).toHaveLength(1);
    const event = relay.published[0]!;
    expect(verifyEvent(event)).toBe(true);
    expect(event.created_at).toBe(Math.floor(NOW / 1000));
    expect(decodeVaultKeyEvent(event, identity)).toBe(container);
    expect(relay.fetches).toHaveLength(2);
  });

  it.each([
    ['another kind', { kind: 37_802, tags: [['d', 'vaultkey']] }],
    ['an associated-key d tag', { kind: 37_801, tags: [['d', '1764504000000123']] }],
    ['two d tags', { kind: 37_801, tags: [['d', 'vaultkey'], ['d', 'vaultkey']] }],
  ])('does not count a record with %s as present', async (_name, shape) => {
    const broken = finalizeEvent({ ...shape, content: 'x', created_at: 1 }, identity.privateKey);
    const relay = fakeRelay({ stored: [broken] });
    expect((await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).status).toBe('written');
  });

  it('never writes when the relay could not be checked', async () => {
    const relay = fakeRelay({ failFetch: [1] });
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toEqual({
      relay: RELAY,
      status: 'failed',
      stage: 'index',
      error: 'Error: relay unreachable',
    });
    expect(relay.published).toEqual([]);
  });

  it('reports a failed write', async () => {
    const relay = fakeRelay({ failPublish: true });
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toMatchObject({ status: 'failed', stage: 'write' });
  });

  it('does not count a write the relay acknowledges but never serves', async () => {
    const relay = fakeRelay({ dropWrites: true });
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toMatchObject({ status: 'failed', stage: 'verify' });
  });

  it('reports a failed read-back', async () => {
    const relay = fakeRelay({ failFetch: [2] });
    expect(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps)).toMatchObject({ status: 'failed', stage: 'verify' });
  });

  it('refuses a container that is not in the stored one-line form, before publishing', async () => {
    const relay = fakeRelay();
    expect(await ensureVaultKeyOnRelay(RELAY, goldenPem, identity, relay.deps)).toMatchObject({ status: 'failed', stage: 'write' });
    expect(relay.published).toEqual([]);
  });

  it('puts no key material in its outcome', async () => {
    const relay = fakeRelay({ failPublish: true });
    const outcome = JSON.stringify(await ensureVaultKeyOnRelay(RELAY, container, identity, relay.deps));
    expect(outcome).not.toContain(container.slice(0, 16));
  });
});
