/**
 * Golden-vector gate for the Vault identity chain, using `meltify-ts`:
 *
 *   encrypted OpenSSH key + passphrase -> 32-byte Ed25519 seed
 *   seed -> 24-word mnemonic (entropy == seed) -> NIP-06 Nostr keys
 *   public key blob -> SHA256 fingerprint
 *
 * Every value must match what Android computes, byte for byte, before the
 * extension may write backups (see AGENTS.md).
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  KeyNotPasswordProtectedError,
  marshalOpenSSHEd25519Key,
  mnemonic24FromSeed,
  nostrKeysFromMnemonic,
  parseEncryptedOpenSSHKey,
  sshFingerprintSha256,
} from 'meltify-ts';
import { describe, expect, it } from 'vitest';
import { ENCRYPTED_FIXTURE_PASSPHRASE, cryptoVectors } from './vectors.js';

// There is one reference vector today; the encrypted fixture wraps the same key.
const [vector] = cryptoVectors.vectors;
if (!vector) throw new Error('crypto-vectors.json has no vectors');

describe('SSH key parsing (Android SshKeyCodec parity)', () => {
  const parsed = parseEncryptedOpenSSHKey(cryptoVectors.keys.encryptedEd25519Pem, ENCRYPTED_FIXTURE_PASSPHRASE);

  it('extracts the expected Ed25519 seed', () => {
    expect(bytesToHex(parsed.seed)).toBe(vector.seedHex);
  });

  it('reports the 128-round work factor of the fixture', () => {
    expect(parsed.rounds).toBe(128);
  });

  it('exposes the expected public key and ssh-keygen fingerprint', () => {
    // An ssh-ed25519 public key blob ends with the raw 32-byte public key.
    expect(bytesToHex(parsed.publicKeyBlob.slice(-32))).toBe(vector.ed25519PubkeyHex);
    expect(sshFingerprintSha256(parsed.publicKeyBlob)).toBe(vector.sshFingerprint);
  });

  it('rejects an unencrypted key, as Android does', () => {
    // Android's SshKeyCodec.parse only accepts passphrase-protected keys.
    expect(() => parseEncryptedOpenSSHKey(cryptoVectors.keys.unencryptedEd25519Pem, 'anything')).toThrow(
      KeyNotPasswordProtectedError,
    );
  });

  it('rejects a wrong passphrase', () => {
    expect(() => parseEncryptedOpenSSHKey(cryptoVectors.keys.encryptedEd25519Pem, 'wrong passphrase')).toThrow();
  });
});

describe('Secret Combinations (24-word mnemonic)', () => {
  const seed = hexToBytes(vector.seedHex);

  it('encodes the seed as the expected 24 words', () => {
    expect(mnemonic24FromSeed(seed)).toBe(vector.mnemonic24);
  });

  it('decodes the 24 words back to the seed (Recover VaultKey direction)', () => {
    // Recovery uses the BIP39 entropy, not the PBKDF2 BIP39 seed.
    expect(bytesToHex(mnemonicToEntropy(vector.mnemonic24, wordlist))).toBe(vector.seedHex);
  });
});

describe('NIP-06 Nostr identity', () => {
  it('derives the expected keys from the 24 words', () => {
    const keys = nostrKeysFromMnemonic(vector.mnemonic24);
    expect(keys.pubKeyHex).toBe(vector.nostrNip06.pubkey);
    expect(keys.privKeyHex).toBe(vector.nostrNip06.privkey);
    expect(keys.npub).toBe(vector.nostrNip06.npub);
    expect(keys.nsec).toBe(vector.nostrNip06.nsec);
  });
});

describe('Writing keys (marshal round trip)', () => {
  it('re-encrypts the seed at 128 rounds and parses it back unchanged', () => {
    const seed = hexToBytes(vector.seedHex);
    const passphrase = 'round-trip-test-passphrase';
    const { pem } = marshalOpenSSHEd25519Key(seed, passphrase, { rounds: 128 });
    const reparsed = parseEncryptedOpenSSHKey(pem, passphrase);
    expect(bytesToHex(reparsed.seed)).toBe(vector.seedHex);
    expect(reparsed.rounds).toBe(128);
    expect(sshFingerprintSha256(reparsed.publicKeyBlob)).toBe(vector.sshFingerprint);
  });
});
