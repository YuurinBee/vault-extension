/**
 * End-to-end read logic with a fake relay transport: records are built the
 * way Android writes them (see `test/nostr/android-records.ts`) from the
 * golden encrypted Vault Key, then read back through both entry points.
 *
 * What this proves: the reader, the identity split and the ownership check
 * agree with each other and with Android's record shape. What it cannot
 * prove: that `vkbckp` matches Android byte for byte, since Android has no
 * golden vector for it yet. The live spike against an Android-written
 * backup closes that gap.
 */
import { marshalOpenSSHEd25519Key } from 'meltify-ts';
import type { Event } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';
import {
  keyIdentity,
  vaultKeyBackupIdentity,
  vaultKeyBackupMnemonic,
  type NostrIdentity,
} from '../../src/backup/identities.js';
import { readWithVaultKey, recoverWithSecretCombinations, type RelayFetch } from '../../src/backup/nostr-backup-reader.js';
import { DEFAULT_BCRYPT_ROUNDS, parseVaultKey } from '../../src/crypto/ssh-key.js';
import { ASSOCIATED_KEY_BACKUP_KIND, VAULT_KEY_BACKUP_KIND } from '../../src/nostr/backup-records.js';
import { ENCRYPTED_FIXTURE_PASSPHRASE as PASSPHRASE, cryptoVectors } from '../golden/vectors.js';
import { androidRecord, singleLineBase64 } from '../nostr/android-records.js';

const vaultKeyPem = cryptoVectors.keys.encryptedEd25519Pem;
const seed = parseVaultKey(vaultKeyPem, PASSPHRASE).seed;
// The encrypted fixture wraps the same key as the single reference vector.
const goldenFingerprint = cryptoVectors.vectors[0]!.sshFingerprint;
const RELAY_A = 'wss://a.test';
const RELAY_B = 'wss://b.test';

/** Fake transport: per relay, a list of events or an error. Records the requests made. */
function fakeFetch(byRelay: Record<string, Event[] | Error>): RelayFetch & { calls: Array<{ url: string; kind: number; author: string; authed: boolean }> } {
  const calls: Array<{ url: string; kind: number; author: string; authed: boolean }> = [];
  const fetch = (async ({ url, authors, kind, authPrivateKey }) => {
    calls.push({ url, kind, author: authors[0]!, authed: authPrivateKey !== undefined });
    const entry = byRelay[url];
    if (entry instanceof Error) throw entry;
    return (entry ?? []).filter((e) => e.kind === kind && authors.includes(e.pubkey));
  }) as RelayFetch & { calls: typeof calls };
  fetch.calls = calls;
  return fetch;
}

function freshKey(passphrase = PASSPHRASE) {
  const otherSeed = crypto.getRandomValues(new Uint8Array(32));
  return { seed: otherSeed, text: singleLineBase64(marshalOpenSSHEd25519Key(otherSeed, passphrase, { rounds: DEFAULT_BCRYPT_ROUNDS }).pem) };
}

function vaultKeyRecord(identity: NostrIdentity, keyText: string, createdAt = 100): Event {
  return androidRecord(identity, VAULT_KEY_BACKUP_KIND, [['d', 'vaultkey']], keyText, createdAt);
}

describe('readWithVaultKey', () => {
  const backupId = vaultKeyBackupIdentity(seed);
  const ownId = keyIdentity(seed);
  const associated = freshKey();

  it('reads both record classes under their own identities from every relay', async () => {
    const fetch = fakeFetch({
      [RELAY_A]: [
        vaultKeyRecord(backupId, singleLineBase64(vaultKeyPem)),
        androidRecord(ownId, ASSOCIATED_KEY_BACKUP_KIND, [['label', 'Laptop'], ['d', '1764000000123456']], associated.text),
      ],
      [RELAY_B]: new Error('offline'),
    });

    const result = await readWithVaultKey(vaultKeyPem, PASSPHRASE, { relays: [RELAY_A, RELAY_B], fetch });

    expect(result.vaultKeyFingerprint).toBe(goldenFingerprint);
    expect(result.vaultKeyCopies).toEqual([
      { source: RELAY_A, recordVersion: 100, matches: true, fingerprint: result.vaultKeyFingerprint },
    ]);
    expect(result.associatedKeys).toMatchObject([
      { source: RELAY_A, createdAt: '1764000000123456', label: 'Laptop', opens: true, rounds: 128 },
    ]);
    expect(result.relays[1]!.fetches.every((f) => !f.ok && f.error?.includes('offline'))).toBe(true);
    // Kind 37801 is asked for under the backup identity, 37802 under the key's own, both authenticated.
    expect(fetch.calls.filter((c) => c.url === RELAY_A)).toEqual([
      { url: RELAY_A, kind: VAULT_KEY_BACKUP_KIND, author: backupId.pubkey, authed: true },
      { url: RELAY_A, kind: ASSOCIATED_KEY_BACKUP_KIND, author: ownId.pubkey, authed: true },
    ]);
  });

  it('flags a Vault Key copy that opens but is a different key, and counts broken records', async () => {
    const other = freshKey();
    const fetch = fakeFetch({
      [RELAY_A]: [
        vaultKeyRecord(backupId, other.text),
        androidRecord(backupId, VAULT_KEY_BACKUP_KIND, [['d', '1']], 'wrong id class'),
      ],
    });
    const result = await readWithVaultKey(vaultKeyPem, PASSPHRASE, { relays: [RELAY_A], fetch });
    expect(result.vaultKeyCopies).toMatchObject([{ matches: false }]);
    expect(result.relays[0]!.fetches[0]!.invalid).toBe(1);
  });

  it('reports an associated key that does not open with the Vault passphrase', async () => {
    const foreign = freshKey('another passphrase');
    const fetch = fakeFetch({
      [RELAY_A]: [androidRecord(ownId, ASSOCIATED_KEY_BACKUP_KIND, [['d', '5']], foreign.text)],
    });
    const result = await readWithVaultKey(vaultKeyPem, PASSPHRASE, { relays: [RELAY_A], fetch });
    expect(result.associatedKeys).toMatchObject([{ createdAt: '5', label: null, opens: false }]);
  });

  it('never puts key material in the result', async () => {
    const fetch = fakeFetch({ [RELAY_A]: [vaultKeyRecord(backupId, singleLineBase64(vaultKeyPem))] });
    const json = JSON.stringify(await readWithVaultKey(vaultKeyPem, PASSPHRASE, { relays: [RELAY_A], fetch }));
    expect(json).not.toContain(singleLineBase64(vaultKeyPem).slice(0, 40));
    expect(json).not.toContain(PASSPHRASE);
    expect(json).not.toContain(vaultKeyBackupMnemonic(seed).split(' ').slice(0, 3).join(' '));
  });
});

describe('recoverWithSecretCombinations', () => {
  const words = vaultKeyBackupMnemonic(seed);
  const identity = vaultKeyBackupIdentity(seed);

  it('finds the Vault Key from the 24 words and accepts it after the ownership check', async () => {
    const fetch = fakeFetch({ [RELAY_A]: [vaultKeyRecord(identity, singleLineBase64(vaultKeyPem))] });
    const result = await recoverWithSecretCombinations(words, PASSPHRASE, { relays: [RELAY_A], fetch });
    expect(result.vaultKeyBackupPubkey).toBe(identity.pubkey);
    expect(result.recoveredFingerprint).toBe(goldenFingerprint);
  });

  it('accepts the one-based positions Android displays', async () => {
    const { wordlist } = await import('@scure/bip39/wordlists/english.js');
    const positions = words.split(' ').map((w) => wordlist.indexOf(w) + 1).join(' ');
    const fetch = fakeFetch({ [RELAY_A]: [vaultKeyRecord(identity, singleLineBase64(vaultKeyPem))] });
    const result = await recoverWithSecretCombinations(positions, PASSPHRASE, { relays: [RELAY_A], fetch });
    expect(result.recoveredFingerprint).not.toBeNull();
  });

  it('rejects a newer copy that decrypts but belongs to other words, and falls back to the older valid one', async () => {
    const impostor = freshKey();
    const fetch = fakeFetch({
      [RELAY_A]: [vaultKeyRecord(identity, impostor.text, 200)],
      [RELAY_B]: [vaultKeyRecord(identity, singleLineBase64(vaultKeyPem), 100)],
    });
    const result = await recoverWithSecretCombinations(words, PASSPHRASE, { relays: [RELAY_A, RELAY_B], fetch });
    expect(result.copies.map((c) => [c.source, c.matches])).toEqual([
      [RELAY_A, false],
      [RELAY_B, true],
    ]);
    expect(result.copies[0]!.error).toMatch(/different Secret Combinations/);
    expect(result.recoveredFingerprint).toBe(result.copies[1]!.fingerprint);
  });

  it('rejects bad input before any network call', async () => {
    const fetch = fakeFetch({});
    const badChecksum = words.split(' ').slice(0, 23).concat('abandon').join(' ');
    await expect(recoverWithSecretCombinations(badChecksum, PASSPHRASE, { fetch })).rejects.toThrow(/checksum/);
    await expect(recoverWithSecretCombinations('1 2 3', PASSPHRASE, { fetch })).rejects.toThrow(/24/);
    await expect(recoverWithSecretCombinations(`${words.split(' ').slice(0, 23).join(' ')} 2049`, PASSPHRASE, { fetch })).rejects.toThrow(/between 1 and 2048/);
    expect(fetch.calls).toEqual([]);
  });
});
