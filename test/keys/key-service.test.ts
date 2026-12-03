import { KeyParseError } from 'meltify-ts';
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
const NOW = Date.UTC(2026, 11, 3, 12);
const goldenContainer = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;

/** An unlocked session over memory storage, with bcrypt faked out. */
async function setup(options: { quorum?: boolean; unlock?: boolean } = {}) {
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
  });
  return { local, session, keys, generated };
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
    expect(list.ok && list.value).toEqual({ keys: [result.value], unreadable: 0, canCreate: true });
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
