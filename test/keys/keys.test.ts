/**
 * Associated keys: name rules, creation IDs, public info and storage.
 * Name and ID cases mirror Android's `KeyServiceTest` and `KeyIdTest`.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { nextCreatedAt, newKeyCreatedAt, randomSubMillisecondTail } from '../../src/keys/key-id.js';
import { checkKeyName, containsReservedKeyNameTerm } from '../../src/keys/key-name.js';
import { readKeyPublicInfo } from '../../src/keys/public-info.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import {
  addAssociatedKey,
  associatedKeyStorageKey,
  listAssociatedKeys,
  readAssociatedKey,
  type AssociatedKeyRecord,
} from '../../src/storage/associated-keys.js';
import { cryptoVectors } from '../golden/vectors.js';

const [vector] = cryptoVectors.vectors;
const goldenContainer = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;

describe('key names (Android KeyService)', () => {
  it('trims and accepts 3–128 characters', () => {
    expect(checkKeyName('  Work key  ')).toEqual({ ok: true, name: 'Work key' });
    expect(checkKeyName('abc')).toEqual({ ok: true, name: 'abc' });
    expect(checkKeyName('x'.repeat(128))).toEqual({ ok: true, name: 'x'.repeat(128) });
  });

  it.each([' ab ', '', 'x'.repeat(129)])('refuses %j for its length', (name) => {
    expect(checkKeyName(name)).toEqual({ ok: false, error: 'length' });
  });

  it.each(['Vault Key', 'vaultkey', 'VAULT KEY', 'vault-key', 'My VaultKey wallet', 'v a u l t k e y', 'Vault Key', 'ｖａｕｌｔｋｅｙ', 'vault​KEY'])(
    'refuses %j for containing "vault"',
    (name) => {
      expect(checkKeyName(name)).toEqual({ ok: false, error: 'reserved' });
    },
  );

  it.each(['Key server', 'Work key', 'vaul key', 'Safe box'])('allows %j, which only looks similar', (name) => {
    expect(containsReservedKeyNameTerm(name)).toBe(false);
  });

  it('drops letters outside the Basic Multilingual Plane, as Kotlin does', () => {
    // U+10428 (Deseret small long I) stays a letter after NFKC. Kotlin sees two
    // surrogate units, neither a letter, so "vau𐐨lt" reads as "vault".
    expect(containsReservedKeyNameTerm('vau\u{10428}lt')).toBe(true);
  });
});

describe('creation IDs (Android KeyId)', () => {
  const nowMillis = 1_762_300_000_000;

  it('fills the sub-millisecond digits with a random 1–999 tail', () => {
    const id = newKeyCreatedAt(nowMillis);
    expect(Math.floor(id / 1000)).toBe(nowMillis);
    expect(id % 1000).toBeGreaterThanOrEqual(1);
    expect(id % 1000).toBeLessThanOrEqual(999);
    expect(Number.isSafeInteger(id)).toBe(true);
  });

  it('does not repeat one ID across same-millisecond draws', () => {
    expect(new Set(Array.from({ length: 64 }, () => newKeyCreatedAt(nowMillis))).size).toBeGreaterThan(1);
  });

  it('keeps the random tail within 1–999', () => {
    for (let i = 0; i < 2000; i += 1) {
      const tail = randomSubMillisecondTail();
      expect(tail >= 1 && tail <= 999).toBe(true);
    }
  });

  it('stays above every stored ID, even when the clock went back', () => {
    const stored = [nowMillis * 1000 + 500, (nowMillis + 60_000) * 1000 + 7];
    expect(nextCreatedAt(stored, nowMillis, () => 1)).toBe(stored[1]! + 1);
    expect(nextCreatedAt(stored, nowMillis + 120_000, () => 3)).toBe((nowMillis + 120_000) * 1000 + 3);
    expect(nextCreatedAt([], nowMillis, () => 9)).toBe(nowMillis * 1000 + 9);
  });
});

describe('public info read without the passphrase', () => {
  it("matches Android's golden key", () => {
    const info = readKeyPublicInfo(goldenContainer)!;
    expect(info.fingerprint).toBe(vector!.sshFingerprint);
    expect(info.rounds).toBe(128);
    const blob = Uint8Array.from(atob(info.publicKey.split(' ')[1]!), (c) => c.charCodeAt(0));
    expect(info.publicKey.startsWith('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5')).toBe(true);
    expect(Buffer.from(blob.slice(-32)).toString('hex')).toBe(vector!.ed25519PubkeyHex);
  });

  it('reads PEM and bare Base64 alike', () => {
    expect(readKeyPublicInfo(cryptoVectors.keys.encryptedEd25519Pem)).toEqual(readKeyPublicInfo(goldenContainer));
  });

  it.each(['', 'not a key', goldenContainer.slice(0, 80)])('returns null for unreadable text %#', (text) => {
    expect(readKeyPublicInfo(text)).toBeNull();
  });
});

describe('associated key storage', () => {
  const record = (createdAt: number, keyName: string | null = 'Work key'): AssociatedKeyRecord => ({
    version: 1,
    createdAt,
    container: goldenContainer,
    keyName,
  });

  it('stores one record per key and lists them oldest first', async () => {
    const local = new MemoryStorageArea();
    await addAssociatedKey(local, record(3_000));
    await addAssociatedKey(local, record(1_000, null));
    expect(local.data.has(associatedKeyStorageKey(3_000))).toBe(true);
    expect(await listAssociatedKeys(local)).toEqual({ keys: [record(1_000, null), record(3_000)], skipped: 0 });
    expect(await readAssociatedKey(local, 3_000)).toEqual(record(3_000));
    expect(await readAssociatedKey(local, 2_000)).toBeNull();
  });

  it('never overwrites a stored key', async () => {
    const local = new MemoryStorageArea();
    await addAssociatedKey(local, record(1_000));
    await expect(addAssociatedKey(local, record(1_000, 'Other'))).rejects.toThrow(/already stored/);
    expect(await readAssociatedKey(local, 1_000)).toEqual(record(1_000));
  });

  it('skips and counts damaged records without hiding the others', async () => {
    const local = new MemoryStorageArea();
    await addAssociatedKey(local, record(1_000));
    await local.set({
      keys_2000: { version: 2, createdAt: 2_000, container: 'x', keyName: null },
      keys_3000: record(4_000), // stored under another key's ID
      keys_5000: 'garbage',
      vaultKey: { unrelated: true },
    });
    expect(await listAssociatedKeys(local)).toEqual({ keys: [record(1_000)], skipped: 3 });
  });

  it('refuses to write an invalid record', async () => {
    await expect(addAssociatedKey(new MemoryStorageArea(), { ...record(1_000), createdAt: 1.5 })).rejects.toThrow(TypeError);
  });
});
