/** 25th word and Sync code, mirroring `SeedifyTest.kt` in vault-kotlin. */
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { vaultKeyBackupMnemonic } from '../../src/backup/identities.js';
import { braveSync25thWord, braveSyncCode } from '../../src/brave/sync-code.js';
import { cryptoVectors } from '../golden/vectors.js';

const EPOCH = Date.UTC(2022, 4, 10);
const DAY = 24 * 60 * 60 * 1000;
const day = (n: number) => new Date(EPOCH + n * DAY);

describe('braveSync25thWord', () => {
  it('uses the last word on day 2047 and wraps to "abandon" on day 2048 and 4096', () => {
    expect(braveSync25thWord(day(2047))).toBe(wordlist[2047]);
    expect(braveSync25thWord(day(2048))).toBe('abandon');
    expect(braveSync25thWord(day(4096))).toBe(wordlist[0]);
  });

  it('rolls over at the rounded half day (2027-12-17T12:00Z), not at midnight', () => {
    expect(new Date(EPOCH + 2047 * DAY + DAY / 2).toISOString()).toBe('2027-12-17T12:00:00.000Z');
    expect(braveSync25thWord(new Date(EPOCH + 2047 * DAY + DAY / 2 - 1))).toBe(wordlist[2047]);
    expect(braveSync25thWord(new Date(EPOCH + 2047 * DAY + DAY / 2))).toBe(wordlist[0]);
  });

  it('rejects dates before the Brave epoch', () => {
    expect(() => braveSync25thWord(new Date(EPOCH - DAY))).toThrow(RangeError);
  });
});

describe('braveSyncCode', () => {
  it('is the 24 vkbckp words plus the 25th word', () => {
    const seed = hexToBytes(cryptoVectors.vectors[0]!.seedHex);
    const words = braveSyncCode(seed, day(4096)).split(' ');
    expect(words).toHaveLength(25);
    expect(words.slice(0, 24).join(' ')).toBe(vaultKeyBackupMnemonic(seed));
    expect(words[24]).toBe(wordlist[0]);
  });
});
