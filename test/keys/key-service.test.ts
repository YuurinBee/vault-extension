import { KeyParseError, UnsupportedKdfRoundsError } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { generateAssociatedKeyContainer, KeyService } from '../../src/keys/key-service.js';
import { MAX_ASSOCIATED_KEYS } from '../../src/keys/key-name.js';
import { readKeyPublicInfo } from '../../src/keys/public-info.js';
import { SessionManager } from '../../src/session/session.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import { addAssociatedKey, listAssociatedKeys } from '../../src/storage/associated-keys.js';
import { markVaultKeyRecovered } from '../../src/storage/vault-key-backup-status.js';
import { VAULT_KEY_STORAGE_KEY } from '../../src/storage/vault-key-record.js';
import { decodeOpenSSHPem } from 'meltify-ts';
import { cryptoVectors } from '../golden/vectors.js';

const FINGERPRINT = 'SHA256:vault-key';
const PASSPHRASE = 'correct horse battery staple';
/** The fake `openKey` accepts this for the golden container (a restored key's own passphrase). */
const KEY_PASSPHRASE = 'key passphrase';
const NOW = Date.UTC(2026, 11, 3, 12);
const goldenContainer = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;

/** An unlocked session over memory storage, with bcrypt faked out. */
async function setup(options: { quorum?: boolean; unlock?: boolean; clipboardFails?: boolean } = {}) {
  const copied: string[] = [];
  const local = new MemoryStorageArea();
  await local.set({ [VAULT_KEY_STORAGE_KEY]: { version: 1, container: 'CONTAINER', fingerprint: FINGERPRINT } });
  if (options.quorum ?? true) await markVaultKeyRecovered(local, FINGERPRINT);
  const decryptFingerprint = (container: string, passphrase: string) => {
    if (container !== 'CONTAINER' || passphrase !== PASSPHRASE) throw new KeyParseError('incorrect passphrase or corrupted key');
    return FINGERPRINT;
  };
  const session = new SessionManager({
    local,
    session: new MemoryStorageArea(),
    now: () => NOW,
    scheduleIdleCheck: async () => undefined,
    cancelIdleCheck: async () => undefined,
    notifyStateChanged: () => undefined,
    decryptFingerprint,
  });
  if (options.unlock ?? true) await session.unlock(PASSPHRASE);
  const generated: Array<{ createdAt: number; passphrase: string }> = [];
  const keys = new KeyService({
    local,
    session,
    now: () => NOW,
    decryptFingerprint,
    generateContainer: (createdAt, passphrase) => {
      generated.push({ createdAt, passphrase });
      return goldenContainer;
    },
    openKey: (container, passphrase) => {
      if (passphrase === 'rounds') throw new UnsupportedKdfRoundsError(16, 128, 8192);
      if (container !== goldenContainer || passphrase !== KEY_PASSPHRASE) throw new KeyParseError('incorrect passphrase or corrupted key');
    },
    copySensitive: async (text) => {
      if (options.clipboardFails) throw new Error('refused');
      copied.push(text);
      return NOW + 60_000;
    },
  });
  return { local, session, keys, generated, copied };
}

describe('KeyService', () => {
  it('creates a named key protected by the Vault Key passphrase and lists it', async () => {
    const { keys, local, generated } = await setup();
    const result = await keys.createKey('  Work key ', PASSPHRASE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const createdAt = result.value.createdAt;
    expect(Math.floor(createdAt / 1000)).toBe(NOW);
    expect(generated).toEqual([{ createdAt, passphrase: PASSPHRASE }]);
    expect(result.value).toEqual({ createdAt, keyName: 'Work key', ...readKeyPublicInfo(goldenContainer) });
    expect((await listAssociatedKeys(local)).keys).toEqual([{ version: 1, createdAt, container: goldenContainer, keyName: 'Work key' }]);

    const list = await keys.listKeys();
    expect(list.ok && list.value).toEqual({ keys: [result.value], unreadable: 0, canCreate: true, pendingLocalBackup: [createdAt] });
  });

  it('refuses while locked, and runs nothing', async () => {
    const { keys, generated } = await setup({ unlock: false });
    expect(await keys.createKey('Work key', PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'locked' }, state: { status: 'locked' } });
    expect(await keys.listKeys()).toMatchObject({ ok: false, failure: { code: 'locked' } });
    expect(generated).toEqual([]);
  });

  it("refuses until the Vault Key's backup reaches quorum, and says so in the list", async () => {
    const { keys, generated } = await setup({ quorum: false });
    expect(await keys.createKey('Work key', PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'vault-key-backup-pending' } });
    const list = await keys.listKeys();
    expect(list.ok && list.value.canCreate).toBe(false);
    expect(generated).toEqual([]);
  });

  it.each([
    ['an empty passphrase', '', 'Work key', { code: 'empty-passphrase' }],
    ['a wrong passphrase', 'wrong', 'Work key', { code: 'wrong-passphrase' }],
    ['a short name', PASSPHRASE, ' ab ', { code: 'invalid-key-name', reason: 'length' }],
    ['a reserved name', PASSPHRASE, 'My VaultKey', { code: 'invalid-key-name', reason: 'reserved' }],
  ])('refuses %s', async (_name, passphrase, keyName, failure) => {
    const { keys, local, generated } = await setup();
    expect(await keys.createKey(keyName, passphrase)).toMatchObject({ ok: false, failure });
    expect(generated).toEqual([]);
    expect((await listAssociatedKeys(local)).keys).toEqual([]);
  });

  it('refuses at the 99-key ceiling', async () => {
    const { keys, local, generated } = await setup();
    for (let i = 1; i <= MAX_ASSOCIATED_KEYS; i += 1) {
      await addAssociatedKey(local, { version: 1, createdAt: i, container: goldenContainer, keyName: `Key ${i}` });
    }
    expect(await keys.createKey('Work key', PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'key-limit' } });
    expect(generated).toEqual([]);
  });

  it('gives a new key an ID above every stored one', async () => {
    const { keys, local } = await setup();
    const future = (NOW + 3_600_000) * 1000 + 5;
    await addAssociatedKey(local, { version: 1, createdAt: future, container: goldenContainer, keyName: 'From another clock' });
    const result = await keys.createKey('Work key', PASSPHRASE);
    expect(result.ok && result.value.createdAt).toBe(future + 1);
  });
});

describe('generateAssociatedKeyContainer (real bcrypt)', () => {
  it("writes Android's container: one line of Base64, 128 rounds, the creation ID as comment", () => {
    const createdAt = NOW * 1000 + 123;
    const container = generateAssociatedKeyContainer(createdAt, PASSPHRASE);
    expect(container).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const parsed = parseVaultKey(container, PASSPHRASE);
    expect(parsed.rounds).toBe(128);
    expect(parsed.cipher).toBe('aes256-ctr');
    expect(parsed.comment).toBe(String(createdAt));
    expect(readKeyPublicInfo(container)?.rounds).toBe(128);
    expect(() => parseVaultKey(container, 'wrong passphrase')).toThrow();
    expect(generateAssociatedKeyContainer(createdAt, PASSPHRASE)).not.toBe(container);
  });
});

describe('KeyService export and local backup', () => {
  /** A stored key (the golden container), with its local backup owed or not. */
  async function withKey(options: Parameters<typeof setup>[0] & { pending?: boolean } = {}) {
    const ctx = await setup(options);
    const createdAt = NOW * 1000 + 42;
    await addAssociatedKey(ctx.local, { version: 1, createdAt, container: goldenContainer, keyName: ' Work key ' }, { pendingLocalBackup: options.pending ?? false });
    return { ...ctx, createdAt };
  }

  it("copies Android's export text with the key's own passphrase, and returns when it clears", async () => {
    const { keys, createdAt, copied } = await withKey();
    const result = await keys.exportKey(createdAt, KEY_PASSPHRASE, 'clipboard');
    expect(result).toMatchObject({ ok: true, value: { clipboardClearsAt: NOW + 60_000 } });
    expect(copied).toHaveLength(1);
    const lines = copied[0]!.split('\n');
    expect(lines.slice(0, 5)).toEqual([
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      goldenContainer,
      '-----END OPENSSH PRIVATE KEY-----',
      `unixTimestamp:${createdAt}`,
      'label:Work key',
    ]);
    expect(lines[5]).toMatch(/^createdAt:\S+, \S+ \d+, \d{4} \d+:\d{2} \S+$/);
    expect(lines).toHaveLength(6);
  });

  it('returns the same text for a QR code, without touching the clipboard', async () => {
    const { keys, createdAt, copied } = await withKey();
    const result = await keys.exportKey(createdAt, KEY_PASSPHRASE, 'qr');
    expect(result.ok && 'exportText' in result.value && result.value.exportText.split('\n')[3]).toBe(`unixTimestamp:${createdAt}`);
    expect(copied).toEqual([]);
  });

  it.each([
    ['a wrong passphrase', 'wrong', { code: 'wrong-key-passphrase' }],
    ['an empty passphrase', '', { code: 'empty-passphrase' }],
    ['an out-of-band work factor', 'rounds', { code: 'key-unsupported-rounds', declaredRounds: 16 }],
  ])('refuses to export with %s', async (_name, passphrase, failure) => {
    const { keys, createdAt, copied } = await withKey();
    expect(await keys.exportKey(createdAt, passphrase, 'clipboard')).toMatchObject({ ok: false, failure });
    expect(await keys.exportKey(createdAt, passphrase, 'qr')).toMatchObject({ ok: false, failure });
    expect(copied).toEqual([]);
  });

  it('refuses an unknown key, a locked session and a refused clipboard', async () => {
    const { keys, createdAt } = await withKey();
    expect(await keys.exportKey(createdAt + 1, KEY_PASSPHRASE, 'qr')).toMatchObject({ ok: false, failure: { code: 'key-not-found' } });
    const locked = await withKey({ unlock: false });
    expect(await locked.keys.exportKey(locked.createdAt, KEY_PASSPHRASE, 'qr')).toMatchObject({ ok: false, failure: { code: 'locked' } });
    const failing = await withKey({ clipboardFails: true });
    expect(await failing.keys.exportKey(failing.createdAt, KEY_PASSPHRASE, 'clipboard')).toMatchObject({
      ok: false,
      failure: { code: 'clipboard-failed' },
    });
  });

  it('owes a local backup for a newly created key, and lists it', async () => {
    const { keys } = await setup();
    const created = await keys.createKey('Work key', PASSPHRASE);
    const list = await keys.listKeys();
    expect(list.ok && list.value.pendingLocalBackup).toEqual([created.ok && created.value.createdAt]);
  });

  it('copies a key whose backup is owed without a passphrase, but no other key', async () => {
    const owed = await withKey({ pending: true });
    expect(await owed.keys.copyForLocalBackup(owed.createdAt)).toMatchObject({ ok: true });
    expect(owed.copied[0]).toContain(`unixTimestamp:${owed.createdAt}`);
    const done = await withKey({ pending: false });
    expect(await done.keys.copyForLocalBackup(done.createdAt)).toMatchObject({ ok: false, failure: { code: 'local-backup-not-pending' } });
    expect(done.copied).toEqual([]);
  });

  it('confirms the backup only with the same key pasted back, in any text form', async () => {
    const { keys, createdAt, copied } = await withKey({ pending: true });
    await keys.copyForLocalBackup(createdAt);
    expect(await keys.confirmLocalBackup(createdAt, '  ')).toMatchObject({ ok: false, failure: { code: 'backup-empty' } });
    expect(await keys.confirmLocalBackup(createdAt, 'hello')).toMatchObject({ ok: false, failure: { code: 'backup-invalid' } });
    const other = generateAssociatedKeyContainer(1, PASSPHRASE);
    expect(await keys.confirmLocalBackup(createdAt, other)).toMatchObject({ ok: false, failure: { code: 'backup-mismatch' } });
    expect((await keys.listKeys()).ok).toBe(true);

    // A notes app may rewrap the text; the PEM form of the same key still matches.
    expect(await keys.confirmLocalBackup(createdAt, cryptoVectors.keys.encryptedEd25519Pem)).toMatchObject({ ok: true });
    const list = await keys.listKeys();
    expect(list.ok && list.value.pendingLocalBackup).toEqual([]);
    expect(await keys.confirmLocalBackup(createdAt, copied[0]!)).toMatchObject({ ok: false, failure: { code: 'local-backup-not-pending' } });
  });
});
