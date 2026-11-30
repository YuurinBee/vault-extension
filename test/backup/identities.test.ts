/**
 * Identity derivation. The NIP-06 step and the seed → 24 words step are
 * already pinned by the Android golden vectors (`test/golden/ssh-chain.test.ts`);
 * this pins the `vkbckp` formula itself, written out independently, so a
 * change in meltify's `deriveSubaccountSeed` would be caught.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { describe, expect, it } from 'vitest';
import {
  identityFromMnemonic,
  keyIdentity,
  vaultKeyBackupIdentity,
  vaultKeyBackupMnemonic,
} from '../../src/backup/identities.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { cryptoVectors } from '../golden/vectors.js';

describe('identities', () => {
  const vector = cryptoVectors.vectors[0]!;
  const seed = hexToBytes(vector.seedHex);

  it('derives the Secret Combinations as mnemonic(SHA256(SHA256("vkbckp") || seed))', () => {
    const expected = entropyToMnemonic(sha256(new Uint8Array([...sha256(utf8ToBytes('vkbckp')), ...seed])), wordlist);
    expect(vaultKeyBackupMnemonic(seed)).toBe(expected);
  });

  it('uses the Android NIP-06 key for the key identity', () => {
    expect(keyIdentity(seed).pubkey).toBe(vector.nostrNip06.pubkey);
  });

  it('keeps the two identities apart', () => {
    expect(vaultKeyBackupIdentity(seed).pubkey).not.toBe(keyIdentity(seed).pubkey);
    expect(vaultKeyBackupIdentity(seed).pubkey).toBe(identityFromMnemonic(vaultKeyBackupMnemonic(seed)).pubkey);
  });
});
