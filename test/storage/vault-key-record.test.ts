import { describe, expect, it } from 'vitest';
import { MemoryStorageArea } from '../../src/storage/area.js';
import {
  CorruptVaultKeyRecordError,
  readVaultKeyRecord,
  VAULT_KEY_STORAGE_KEY,
  writeVaultKeyRecord,
} from '../../src/storage/vault-key-record.js';

const record = { version: 1 as const, container: 'b3BlbnNzaC1rZXktdjE=', fingerprint: 'SHA256:abc' };

describe('Vault Key record', () => {
  it('reads null when nothing is stored', async () => {
    expect(await readVaultKeyRecord(new MemoryStorageArea())).toBeNull();
  });

  it('round-trips a valid record', async () => {
    const local = new MemoryStorageArea();
    await writeVaultKeyRecord(local, record);
    expect(await readVaultKeyRecord(local)).toEqual(record);
  });

  it('drops unknown fields, so nothing unexpected is carried along', async () => {
    const local = new MemoryStorageArea();
    await local.set({ [VAULT_KEY_STORAGE_KEY]: { ...record, passphrase: 'never stored' } });
    expect(await readVaultKeyRecord(local)).toEqual(record);
  });

  it.each([
    ['a string', 'x'],
    ['another version', { ...record, version: 2 }],
    ['an empty container', { ...record, container: '  ' }],
    ['a fingerprint without SHA256:', { ...record, fingerprint: 'MD5:aa' }],
  ])('rejects %s', async (_name, value) => {
    const local = new MemoryStorageArea();
    await local.set({ [VAULT_KEY_STORAGE_KEY]: value });
    await expect(readVaultKeyRecord(local)).rejects.toThrow(CorruptVaultKeyRecordError);
  });

  it('refuses to write an invalid record', async () => {
    const local = new MemoryStorageArea();
    await expect(writeVaultKeyRecord(local, { ...record, container: '' })).rejects.toThrow(CorruptVaultKeyRecordError);
    expect(local.data.size).toBe(0);
  });
});
