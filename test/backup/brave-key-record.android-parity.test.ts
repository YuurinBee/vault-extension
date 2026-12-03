/**
 * What the Brave source commits for an associated key, judged the way
 * Android reads it: the production write path (brave-sync-ts `pushPassword`)
 * against a fake litesync server, then decrypted and parsed with the mirrored
 * Android crypto and field numbers (`PasswordEntityCodec`, `PasswordReader`,
 * `BraveSyncBackupService`). Per AGENTS.md this is the mirrored-values check;
 * a real Android round trip is still required.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { braveKeySource } from '../../src/backup/key-backup-sources.js';
import { DEFAULT_BACKUP_SOURCES } from '../../src/backup/vault-key-backup.js';
import { backupIdOf, labelOf } from '../../src/brave/backup-records.js';
import { listBravePasswords } from '../../src/brave/list-passwords.js';
import { braveSyncCodeFromMnemonic } from '../../src/brave/sync-code.js';
import { clientTagHash, computeKeyName, decrypt, derivePbkdf2Keys } from '../brave/android-nigori.js';
import { FakeBraveServer, PASSWORD_TYPE_ID } from '../brave/fake-brave-server.js';
import { bytesOf, fields, stringOf, varintOf, type Field } from '../brave/proto-wire.js';
import { fixtureContainer } from './key-fixtures.js';

const ENDPOINT = 'https://litesync.test/litesync';
// Any valid 24 words: the chain only depends on them, not on the Vault Key.
const syncCode = braveSyncCodeFromMnemonic(`${'abandon '.repeat(23)}art`, new Date(Date.UTC(2026, 11, 3, 6)));
const androidKeys = derivePbkdf2Keys(syncCode);
const KEY_ID = 1_764_504_000_123_456;
const container = fixtureContainer(3);

let server: FakeBraveServer;
beforeEach(() => {
  server = new FakeBraveServer();
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => vi.unstubAllGlobals());

function source(opens = true) {
  return braveKeySource({ ...DEFAULT_BACKUP_SOURCES[2]!, endpoint: ENDPOINT }, {
    passphrase: 'unused',
    keyIdentity: { privateKey: new Uint8Array(32), pubkey: '' },
    syncCode,
    now: () => Date.UTC(2026, 11, 3, 6),
    opensWithPassphrase: () => opens,
  });
}

/** Android's `PasswordReader.parseData`, including the notes container (field 22). */
function readAsAndroid(entity: Uint8Array) {
  const outer = fields(entity);
  const specifics = fields(bytesOf(fields(bytesOf(outer, 21)!), PASSWORD_TYPE_ID)!);
  const encrypted = fields(bytesOf(specifics, 1)!);
  const data = fields(decrypt(Buffer.from(stringOf(encrypted, 2)!, 'base64'), androidKeys));
  const notesField = bytesOf(data, 22);
  const notes = notesField
    ? fields(notesField)
        .filter((f: Field) => f.number === 1)
        .map((f: Field) => fields(f.bytes!))
    : [];
  return { outer, encryptedKeyName: stringOf(encrypted, 1), data, notes };
}

const passwordCommits = () => server.committed.filter((e) => bytesOf(fields(bytesOf(fields(e), 21)!), PASSWORD_TYPE_ID));

describe('Brave associated-key record, as Android reads it', () => {
  it('writes URL https://<id>.zenten/, username <id>, the container, and one note label:<name>', async () => {
    await source().write({ version: 1, createdAt: KEY_ID, container, keyName: ' Work laptop ' });
    expect(passwordCommits()).toHaveLength(1);
    const record = readAsAndroid(passwordCommits()[0]!);
    const url = `https://${KEY_ID}.zenten/`;
    expect(stringOf(record.data, 2)).toBe(url); // signon_realm
    expect(stringOf(record.data, 3)).toBe(url); // origin
    expect(stringOf(record.data, 6)).toBe(String(KEY_ID));
    expect(stringOf(record.data, 8)).toBe(container);
    expect(varintOf(record.data, 13)).toBe(3n); // manually added
    expect(stringOf(record.outer, 23)).toBe(clientTagHash(url, String(KEY_ID), url));
    expect(record.encryptedKeyName).toBe(computeKeyName(androidKeys));
    // Note: unique_display_name "", value "label:<name>", hide_by_default false.
    expect(record.notes).toHaveLength(1);
    expect(stringOf(record.notes[0]!, 1) ?? '').toBe('');
    expect(stringOf(record.notes[0]!, 2)).toBe('label:Work laptop');
    expect(varintOf(record.notes[0]!, 4) ?? 0n).toBe(0n);
  });

  it('writes no note for a key without a name', async () => {
    await source().write({ version: 1, createdAt: KEY_ID, container, keyName: null });
    expect(readAsAndroid(passwordCommits()[0]!).notes).toHaveLength(0);
  });

  it('is listed back as this key, with its name, by the Android-compatible reader', async () => {
    await source().write({ version: 1, createdAt: KEY_ID, container, keyName: 'Work laptop' });
    const { passwords } = await listBravePasswords(ENDPOINT, syncCode);
    expect(passwords.map((entry) => [backupIdOf(entry), labelOf(entry), entry.password])).toEqual([
      [String(KEY_ID), 'Work laptop', container],
    ]);
    const index = await source().index();
    expect([...index.ids]).toEqual([String(KEY_ID)]);
    expect(await index.candidates.get(String(KEY_ID))![0]!.restore()).toEqual({
      version: 1,
      createdAt: KEY_ID,
      container,
      keyName: 'Work laptop',
    });
  });

  it('refuses to write a key that does not open with the Vault Key passphrase, as Android’s canonicalKey does', async () => {
    await expect(source(false).write({ version: 1, createdAt: KEY_ID, container, keyName: null })).rejects.toThrow(/passphrase/);
    expect(server.committed).toHaveLength(0);
  });
});
