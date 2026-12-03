/**
 * What the Brave writer actually sends, judged the way Android reads it.
 *
 * Runs `ensureVaultKeyOnBrave` with the production list and write paths
 * (brave-sync-ts) against a fake litesync server, captures every committed
 * entity, then decrypts and parses it with the mirrored Android crypto and
 * Android's field numbers (`PasswordEntityCodec`, `PasswordReader`,
 * `NigoriInitializer`, `SyncMessages` in `vault-kotlin`). Per AGENTS.md this
 * is the mirrored-values check; a real Android round trip is still required.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { vaultKeyBackupMnemonic } from '../../src/backup/identities.js';
import { ensureVaultKeyOnBrave } from '../../src/backup/brave-vault-key-writer.js';
import { braveSyncCodeFromMnemonic } from '../../src/brave/sync-code.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import {
  clientTagHash,
  computeKeyName,
  decrypt,
  derivePbkdf2Keys,
  derivePbkdf2UserKey,
  encrypt,
} from '../brave/android-nigori.js';
import { FakeBraveServer, NIGORI_TYPE_ID, PASSWORD_TYPE_ID } from '../brave/fake-brave-server.js';
import { bytesOf, fields, message, stringOf, varintOf, type Field } from '../brave/proto-wire.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const ENDPOINT = 'https://litesync.test/litesync';
const VAULT_KEY_URL = 'https://vaultkey.zenten/';
const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
const container = decodeOpenSSHPem(goldenPem).b64;
const seed = parseVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE).seed;
const syncCode = braveSyncCodeFromMnemonic(vaultKeyBackupMnemonic(seed), new Date(Date.UTC(2026, 11, 3, 6)));
seed.fill(0);
const androidKeys = derivePbkdf2Keys(syncCode);

let server: FakeBraveServer;
beforeEach(() => {
  server = new FakeBraveServer();
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** The Nigori entity Android's `NigoriInitializer.entity` commits for a new chain. */
function androidNigoriEntity(): Uint8Array {
  const keyName = computeKeyName(androidKeys);
  const keybag = message((w) =>
    w.bytes(2, message((k) => {
      k.string(1, keyName);
      k.bytes(2, derivePbkdf2UserKey(syncCode));
      k.bytes(3, androidKeys.encryptionKey);
      k.bytes(4, androidKeys.macKey);
    })),
  );
  const encryptedKeybag = message((w) => {
    w.string(1, keyName);
    w.string(2, encrypt(keybag, androidKeys).toString('base64'));
  });
  const nigori = message((w) => {
    w.bytes(1, encryptedKeybag);
    w.varint(2, 1);
    w.varint(24, 1);
    w.varint(30, 4);
    w.varint(33, 1_764_741_600_000);
    w.varint(45, 1);
  });
  return message((w) => {
    w.string(1, 'nigori');
    w.varint(4, 0);
    w.string(7, 'Nigori');
    w.bytes(21, message((s) => s.bytes(NIGORI_TYPE_ID, nigori)));
    w.varint(22, 0);
  });
}

/** Android's `PasswordReader.parseData` over a committed password entity. */
function readAsAndroid(entity: Uint8Array) {
  const outer = fields(entity);
  const passwordSpecifics = fields(bytesOf(fields(bytesOf(outer, 21)!), PASSWORD_TYPE_ID)!);
  const encrypted = fields(bytesOf(passwordSpecifics, 1)!);
  const data = fields(decrypt(Buffer.from(stringOf(encrypted, 2)!, 'base64'), androidKeys));
  const notes = bytesOf(data, 22);
  return {
    outer,
    passwordSpecifics,
    encryptedKeyName: stringOf(encrypted, 1),
    data,
    signonRealm: stringOf(data, 2),
    origin: stringOf(data, 3),
    username: stringOf(data, 6),
    password: stringOf(data, 8),
    noteCount: notes ? fields(notes).filter((f: Field) => f.number === 1).length : 0,
  };
}

const passwordCommits = () => server.committed.filter((e) => bytesOf(fields(bytesOf(fields(e), 21)!), PASSWORD_TYPE_ID));
const nigoriCommits = () => server.committed.filter((e) => bytesOf(fields(bytesOf(fields(e), 21)!), NIGORI_TYPE_ID));

describe('Brave Vault Key record, as Android reads it', () => {
  it('on a chain Android initialized: writes one record Android decrypts to the Vault Key', async () => {
    server.store(androidNigoriEntity());
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode)).toEqual({ endpoint: ENDPOINT, status: 'written' });
    expect(nigoriCommits()).toHaveLength(0); // the existing chain is reused, never re-initialized
    expect(passwordCommits()).toHaveLength(1);

    const record = readAsAndroid(passwordCommits()[0]!);
    // BraveSyncBackupService: URL, username and password; the Vault Key record has no note.
    expect(record.signonRealm).toBe(VAULT_KEY_URL);
    expect(record.origin).toBe(VAULT_KEY_URL);
    expect(record.username).toBe('vaultkey');
    expect(record.password).toBe(container);
    expect(record.noteCount).toBe(0);
    // PasswordEntityCodec.entity: new entity, realm as name, Chromium client tag hash.
    expect(varintOf(record.outer, 4)).toBe(0n);
    expect(stringOf(record.outer, 7)).toBe(VAULT_KEY_URL);
    expect(stringOf(record.outer, 23)).toBe(clientTagHash(VAULT_KEY_URL, 'vaultkey', VAULT_KEY_URL));
    expect(record.encryptedKeyName).toBe(computeKeyName(androidKeys));
    // Both encrypted copies are present, as Android writes them (fields 1 and 5).
    expect(bytesOf(record.passwordSpecifics, 5)).toBeDefined();
    // PasswordSpecificsData: scheme HTML, manually added, not blocklisted.
    expect(varintOf(record.data, 1)).toBe(0n);
    expect(varintOf(record.data, 12)).toBe(0n);
    expect(varintOf(record.data, 13)).toBe(3n);
  });

  it('on a new chain: first commits a Nigori record matching Android’s NigoriInitializer', async () => {
    expect((await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode)).status).toBe('written');
    expect(nigoriCommits()).toHaveLength(1);
    const outer = fields(nigoriCommits()[0]!);
    expect(stringOf(outer, 1)).toBe('nigori');
    expect(varintOf(outer, 4)).toBe(0n);
    expect(stringOf(outer, 7)).toBe('Nigori');
    const nigori = fields(bytesOf(fields(bytesOf(outer, 21)!), NIGORI_TYPE_ID)!);
    expect(varintOf(nigori, 2)).toBe(1n); // keybag_is_frozen
    expect(varintOf(nigori, 24)).toBe(1n); // encrypt_everything
    expect(varintOf(nigori, 30)).toBe(4n); // CUSTOM_PASSPHRASE
    expect(varintOf(nigori, 45)).toBe(1n); // PBKDF2

    // The keybag opens with Android's keys and holds exactly Android's key set.
    const keybag = fields(bytesOf(nigori, 1)!);
    expect(stringOf(keybag, 1)).toBe(computeKeyName(androidKeys));
    const key = fields(bytesOf(fields(decrypt(Buffer.from(stringOf(keybag, 2)!, 'base64'), androidKeys)), 2)!);
    expect(stringOf(key, 1)).toBe(computeKeyName(androidKeys));
    expect(Buffer.from(bytesOf(key, 2)!)).toEqual(derivePbkdf2UserKey(syncCode));
    expect(Buffer.from(bytesOf(key, 3)!)).toEqual(androidKeys.encryptionKey);
    expect(Buffer.from(bytesOf(key, 4)!)).toEqual(androidKeys.macKey);

    expect(readAsAndroid(passwordCommits()[0]!).password).toBe(container);
  });

  it('writes nothing when the chain already holds the Vault Key record', async () => {
    server.store(androidNigoriEntity());
    await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode);
    const commitsAfterFirst = server.committed.length;
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode)).toEqual({ endpoint: ENDPOINT, status: 'present' });
    expect(server.committed).toHaveLength(commitsAfterFirst);
  });

  it('does not count a commit the server acknowledges but never serves', async () => {
    server.store(androidNigoriEntity());
    server.dropCommits = true;
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode)).toMatchObject({ status: 'failed', stage: 'verify' });
  });

  it('never writes when the server cannot be listed', async () => {
    server.failWith = 503;
    expect(await ensureVaultKeyOnBrave(ENDPOINT, container, syncCode)).toMatchObject({ status: 'failed', stage: 'index' });
    expect(server.committed).toHaveLength(0);
  });
});
