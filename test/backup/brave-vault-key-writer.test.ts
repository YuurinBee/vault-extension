/**
 * The Brave writer's decisions, over fake list and write functions: when a
 * record counts as present (Android's `keyId`), and that a failed or
 * unconfirmed step is reported without writing over anything.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { ensureVaultKeyOnBrave, type BravePasswordWriter } from '../../src/backup/brave-vault-key-writer.js';
import type { PasswordEntry } from 'brave-sync-ts';
import type { BraveListResult } from '../../src/brave/list-passwords.js';
import { cryptoVectors } from '../golden/vectors.js';

const ENDPOINT = 'https://litesync.test/litesync';
const SYNC_CODE = `${'abandon '.repeat(23)}art zoo`;
const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;

/** A decrypted entry as brave-sync-ts lists it; the writer reads origin, username and notes. */
const entry = (overrides: Partial<PasswordEntry> = {}): PasswordEntry => ({
  id: 'entity-1',
  version: 1n,
  clientTagHash: '',
  name: 'https://vaultkey.zenten/',
  signonRealm: 'https://vaultkey.zenten/',
  origin: 'https://vaultkey.zenten/',
  username: 'vaultkey',
  password: container,
  usernameElement: '',
  passwordElement: '',
  scheme: 0,
  type: 3,
  timesUsed: 0,
  blacklisted: false,
  notes: [],
  ...overrides,
});

function fakes(options: { lists: Array<BraveListResult | Error>; writeError?: Error }) {
  const lists = [...options.lists];
  const writes: Array<Parameters<BravePasswordWriter>[0]> = [];
  const listCalls: Array<[string, string]> = [];
  return {
    writes,
    listCalls,
    deps: {
      list: async (endpoint: string, syncCode: string) => {
        listCalls.push([endpoint, syncCode]);
        const next = lists.shift();
        if (next === undefined) throw new Error('unexpected list');
        if (next instanceof Error) throw next;
        return next;
      },
      write: async (o: Parameters<BravePasswordWriter>[0]) => {
        writes.push(o);
        if (options.writeError) throw options.writeError;
      },
    },
  };
}

const chain = (passwords: PasswordEntry[]): BraveListResult => ({ chainInitialized: true, passwords, decryptionFailures: 0 });
const EMPTY_CHAIN: BraveListResult = { chainInitialized: false, passwords: [], decryptionFailures: 0 };

describe('ensureVaultKeyOnBrave', () => {
  it('writes nothing when the Vault Key record is present', async () => {
    const f = fakes({ lists: [chain([entry()])] });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).toEqual({ endpoint: ENDPOINT, status: 'present' });
    expect(f.writes).toEqual([]);
    expect(f.listCalls).toEqual([[ENDPOINT, SYNC_CODE]]);
  });

  it('writes the record to a chain that was never initialized, then confirms it', async () => {
    const f = fakes({ lists: [EMPTY_CHAIN, chain([entry()])] });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).toEqual({ endpoint: ENDPOINT, status: 'written' });
    expect(f.writes).toEqual([
      { endpoint: ENDPOINT, syncCode: SYNC_CODE, url: 'https://vaultkey.zenten/', username: 'vaultkey', password: container },
    ]);
  });

  it.each([
    ['a note (the Vault Key record never has one)', entry({ notes: [{ uniqueDisplayName: '', value: 'label:VaultKey', hideByDefault: false }] })],
    ['a different URL', entry({ origin: 'https://other.zenten/' })],
    ['a different username', entry({ username: 'VaultKey' })],
    ['an associated-key ID', entry({ origin: 'https://1764504000000123.zenten/', username: '1764504000000123' })],
  ])('does not count a record with %s as present', async (_name, other) => {
    const f = fakes({ lists: [chain([other]), chain([other, entry()])] });
    expect((await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).status).toBe('written');
    expect(f.writes).toHaveLength(1);
  });

  it('never writes when the chain could not be listed', async () => {
    const f = fakes({ lists: [new Error('HTTP error: 503')] });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).toEqual({
      endpoint: ENDPOINT,
      status: 'failed',
      stage: 'index',
      error: 'Error: HTTP error: 503',
    });
    expect(f.writes).toEqual([]);
  });

  it('reports a rejected write', async () => {
    const f = fakes({ lists: [EMPTY_CHAIN], writeError: new Error('Storage limit reached') });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).toMatchObject({
      status: 'failed',
      stage: 'write',
      error: 'Error: Storage limit reached',
    });
  });

  it.each([
    ['still absent', chain([])],
    ['unreadable', new Error('HTTP error: 500')],
  ])('reports a read-back that is %s', async (_name, second) => {
    const f = fakes({ lists: [EMPTY_CHAIN, second] });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps)).toMatchObject({ status: 'failed', stage: 'verify' });
  });

  it('refuses a container that is not in the stored one-line form, before writing', async () => {
    const f = fakes({ lists: [EMPTY_CHAIN] });
    expect(await ensureVaultKeyOnBrave(ENDPOINT, goldenPem, SYNC_CODE, f.deps)).toMatchObject({ status: 'failed', stage: 'write' });
    expect(f.writes).toEqual([]);
  });

  it('puts no key material or Sync code in its outcome', async () => {
    const f = fakes({ lists: [EMPTY_CHAIN], writeError: new Error('rejected') });
    const outcome = JSON.stringify(await ensureVaultKeyOnBrave(ENDPOINT, container, SYNC_CODE, f.deps));
    expect(outcome).not.toContain(container.slice(0, 16));
    expect(outcome).not.toContain('abandon');
  });
});
