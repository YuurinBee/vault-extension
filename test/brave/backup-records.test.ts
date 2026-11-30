/** Brave Sync record contract from `BraveSyncBackupService.keyId` and `notesText`. */
import { describe, expect, it } from 'vitest';
import { backupIdOf, labelOf, type BravePasswordEntry } from '../../src/brave/backup-records.js';

function entry(origin: string, username: string, notes: string[] = []): BravePasswordEntry {
  return { origin, username, password: 'key', notes: notes.map((value) => ({ value })), version: 1n };
}

describe('backupIdOf', () => {
  it('recognizes the Vault Key record only with no note', () => {
    expect(backupIdOf(entry('https://vaultkey.zenten/', 'vaultkey'))).toBe('vaultkey');
    expect(backupIdOf(entry('https://vaultkey.zenten/', 'vaultkey', ['label:x']))).toBeNull();
  });

  it('recognizes an associated-key record with zero or one note', () => {
    expect(backupIdOf(entry('https://1764000000123456.zenten/', '1764000000123456'))).toBe('1764000000123456');
    expect(backupIdOf(entry('https://5.zenten/', '5', ['label:Work']))).toBe('5');
    expect(backupIdOf(entry('https://5.zenten/', '5', ['a', 'b']))).toBeNull();
  });

  it.each([
    ['URL and username disagree', 'https://6.zenten/', '5'],
    ['Vault Key URL with a numeric username', 'https://vaultkey.zenten/', '5'],
    ['missing trailing slash', 'https://5.zenten', '5'],
    ['an ordinary saved password', 'https://example.com/', 'alice'],
    ['a signed ID', 'https://-5.zenten/', '-5'],
    ['an ID beyond a signed 64-bit integer', 'https://9223372036854775808.zenten/', '9223372036854775808'],
  ])('rejects %s', (_name, origin, username) => {
    expect(backupIdOf(entry(origin, username))).toBeNull();
  });
});

describe('labelOf', () => {
  it.each([
    [['label:Work laptop'], 'Work laptop'],
    [['label: Work'], null],
    [['label:Work '], null],
    [['label:'], null],
    [['label:   '], null],
    [['Work'], null],
    [[], null],
    [['label:a', 'label:b'], null],
  ])('%j gives %j', (notes, expected) => {
    expect(labelOf(entry('https://5.zenten/', '5', notes))).toBe(expected);
  });
});
