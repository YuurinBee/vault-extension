/**
 * The Brave Sync code for a Vault, built as Android builds it (`Seedify.kt`):
 * the 24 Secret Combinations words (`vkbckp`) plus Brave's date-derived 25th
 * word.
 *
 * The 25th word is a freshness token only. brave-sync-ts and Android both
 * derive the auth key and Nigori keys from the first 24 words, so the word
 * never changes which chain is addressed. It is still added so the code is in
 * Brave's normal 25-word format.
 */
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { vaultKeyBackupMnemonic } from '../backup/identities.js';

/** Day 0 of Brave's time-limited words (`kWordsv2Epoch`). */
const BRAVE_SYNC_EPOCH_MS = Date.UTC(2022, 4, 10); // 2022-05-10T00:00:00Z
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Brave's 25th word for a moment in time.
 *
 * - Days are rounded to the nearest whole day, as Brave's `std::round` and
 *   Android's `Math.round` do, so the word changes at noon UTC.
 * - The day index wraps modulo 2048 (`TimeLimitedWords::GetWordByIndex`), so
 *   2027-12-17T12:00Z gives "abandon" again instead of failing.
 * - Dates before the epoch are rejected, as Brave rejects them.
 */
export function braveSync25thWord(now: Date = new Date()): string {
  const dayIndex = Math.round((now.getTime() - BRAVE_SYNC_EPOCH_MS) / MS_PER_DAY);
  if (!(dayIndex >= 0)) throw new RangeError('Date is before the Brave Sync epoch');
  return wordlist[dayIndex % wordlist.length]!;
}

/**
 * Sync code for a Vault Key seed. Derive it once per run and reuse it for
 * every Brave endpoint, as Android does, so a run that spans noon UTC never
 * mixes two codes.
 */
export function braveSyncCode(vaultKeySeed: Uint8Array, now: Date = new Date()): string {
  return `${vaultKeyBackupMnemonic(vaultKeySeed)} ${braveSync25thWord(now)}`;
}

/** Sync code from Secret Combinations already converted to their 24 words. */
export function braveSyncCodeFromMnemonic(mnemonic: string, now: Date = new Date()): string {
  return `${mnemonic} ${braveSync25thWord(now)}`;
}
