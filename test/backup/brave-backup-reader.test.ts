/**
 * Brave read paths over a fake lister, using records shaped as Android writes
 * them (`BraveSyncBackupService`) and the golden encrypted Vault Key.
 */
import { marshalOpenSSHEd25519Key } from 'meltify-ts';
import type { PasswordEntry } from 'brave-sync-ts';
import { describe, expect, it } from 'vitest';
import { vaultKeyBackupMnemonic } from '../../src/backup/identities.js';
import { readBraveWithVaultKey, recoverBraveWithSecretCombinations } from '../../src/backup/brave-backup-reader.js';
import type { BraveLister, BraveListResult } from '../../src/brave/list-passwords.js';
import { DEFAULT_BCRYPT_ROUNDS, parseVaultKey } from '../../src/crypto/ssh-key.js';
import { ENCRYPTED_FIXTURE_PASSPHRASE as PASSPHRASE, cryptoVectors } from '../golden/vectors.js';
import { singleLineBase64 } from '../nostr/android-records.js';

const vaultKeyText = singleLineBase64(cryptoVectors.keys.encryptedEd25519Pem);
const seed = parseVaultKey(vaultKeyText, PASSPHRASE).seed;
const words = vaultKeyBackupMnemonic(seed);
const goldenFingerprint = cryptoVectors.vectors[0]!.sshFingerprint;
const NOW = new Date('2026-11-30T10:00:00Z');
const A = 'https://a.test/litesync';
const B = 'https://b.test/litesync';

function record(id: string, password: string, version: number, notes: string[] = []): PasswordEntry {
  const url = `https://${id}.zenten/`;
  return {
    id: `entity-${id}-${version}`,
    version: BigInt(version),
    clientTagHash: '',
    name: url,
    signonRealm: url,
    origin: url,
    username: id,
    password,
    usernameElement: '',
    passwordElement: '',
    scheme: 0,
    type: 3,
    timesUsed: 0,
    blacklisted: false,
    notes: notes.map((value) => ({ uniqueDisplayName: '', value, hideByDefault: false })),
  } as PasswordEntry;
}

function fakeLister(byEndpoint: Record<string, BraveListResult | Error>) {
  const calls: Array<{ endpoint: string; syncCode: string }> = [];
  const list: BraveLister = async (endpoint, syncCode) => {
    calls.push({ endpoint, syncCode });
    const result = byEndpoint[endpoint];
    if (result instanceof Error) throw result;
    return result ?? { chainInitialized: false, passwords: [], decryptionFailures: 0 };
  };
  return { list, calls };
}

const freshKey = (passphrase = PASSPHRASE) =>
  singleLineBase64(marshalOpenSSHEd25519Key(crypto.getRandomValues(new Uint8Array(32)), passphrase, { rounds: DEFAULT_BCRYPT_ROUNDS }).pem);

describe('readBraveWithVaultKey', () => {
  it('reads the Vault Key and labelled associated keys, using one Sync code for every endpoint', async () => {
    const associated = freshKey();
    const { list, calls } = fakeLister({
      [A]: {
        chainInitialized: true,
        decryptionFailures: 1,
        passwords: [
          record('vaultkey', vaultKeyText, 3),
          record('1764000000123456', associated, 4, ['label:Work laptop']),
          { ...record('9', associated, 5), origin: 'https://example.com/', username: 'alice' } as PasswordEntry,
        ],
      },
      [B]: new Error('HTTP error: 503'),
    });

    const result = await readBraveWithVaultKey(vaultKeyText, PASSPHRASE, { endpoints: [A, B], list, now: NOW });

    expect(result.vaultKeyFingerprint).toBe(goldenFingerprint);
    expect(result.vaultKeyCopies).toEqual([{ source: A, recordVersion: 3, matches: true, fingerprint: goldenFingerprint }]);
    expect(result.associatedKeys).toMatchObject([
      { source: A, createdAt: '1764000000123456', label: 'Work laptop', opens: true, rounds: 128, recordVersion: 4 },
    ]);
    expect(result.endpoints[0]).toMatchObject({ ok: true, chainInitialized: true, records: 3, notVault: 1, decryptionFailures: 1 });
    expect(result.endpoints[1]).toMatchObject({ ok: false, error: 'Error: HTTP error: 503' });
    // Same 25-word code everywhere: the vkbckp words plus today's word.
    expect(new Set(calls.map((c) => c.syncCode)).size).toBe(1);
    expect(calls[0]!.syncCode.split(' ').slice(0, 24).join(' ')).toBe(words);
  });

  it('reports a server with no chain as reachable but empty', async () => {
    const { list } = fakeLister({});
    const result = await readBraveWithVaultKey(vaultKeyText, PASSPHRASE, { endpoints: [A], list, now: NOW });
    expect(result.endpoints[0]).toMatchObject({ ok: true, chainInitialized: false, records: 0 });
    expect(result.vaultKeyCopies).toEqual([]);
  });
});

describe('recoverBraveWithSecretCombinations', () => {
  it('accepts the copy that re-derives the entered words, newest first within an endpoint', async () => {
    const { list } = fakeLister({
      [A]: {
        chainInitialized: true,
        decryptionFailures: 0,
        passwords: [record('vaultkey', vaultKeyText, 2), record('vaultkey', freshKey(), 9), record('7', freshKey(), 1)],
      },
    });
    const result = await recoverBraveWithSecretCombinations(words, PASSPHRASE, { endpoints: [A], list, now: NOW });
    expect(result.copies.map((c) => [c.recordVersion, c.matches])).toEqual([
      [9, false],
      [2, true],
    ]);
    expect(result.recoveredFingerprint).toBe(goldenFingerprint);
    // The associated-key record is valid, just not needed here.
    expect(result.endpoints[0]!.notVault).toBe(0);
  });

  it('keeps endpoint order: an older valid copy on the first endpoint wins over a newer one on the second', async () => {
    const { list } = fakeLister({
      [A]: { chainInitialized: true, decryptionFailures: 0, passwords: [record('vaultkey', vaultKeyText, 1)] },
      [B]: { chainInitialized: true, decryptionFailures: 0, passwords: [record('vaultkey', vaultKeyText, 50)] },
    });
    const result = await recoverBraveWithSecretCombinations(words, PASSPHRASE, { endpoints: [A, B], list, now: NOW });
    expect(result.copies.map((c) => c.source)).toEqual([A, B]);
  });
});
