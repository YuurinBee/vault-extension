/**
 * The Nostr identities that own Vault backup records, derived exactly as
 * Android does (`vault-kotlin/.../crypto/NostrKeyDerivation.kt` and
 * `Seedify.kt`).
 *
 * Two identities exist, and they must never be mixed:
 *
 * - **Vault Key backup identity** owns Vault Key records (kind 37801). It is the
 *   NIP-06 key of the `vkbckp` sub-account mnemonic, which is also the 24
 *   Secret Combinations the user writes down. That is what makes the Vault Key
 *   recoverable from those words alone.
 * - **Key identity** owns associated-key records (kind 37802). It is the NIP-06
 *   key of the Vault Key's own 24-word mnemonic, so reading those records
 *   needs the decrypted Vault Key.
 *
 * Nothing here is stored; callers derive identities per run and drop them.
 */
import { deriveSubaccountSeed, mnemonic24FromSeed, nostrKeysFromMnemonic } from 'meltify-ts';
import { hexToBytes } from '@noble/hashes/utils.js';
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

/**
 * Sub-account label for the Vault Key backup seed ("VK" + "BCKP"). Part of the
 * derivation contract: a different spelling gives different words and a
 * different Nostr identity.
 */
export const VAULT_KEY_BACKUP_SUBACCOUNT = 'vkbckp';

export interface NostrIdentity {
  /** 32-byte secp256k1 private key. Only used to sign events and NIP-42 challenges. */
  privateKey: Uint8Array;
  /** Lowercase hex x-only public key, as carried in an event's `pubkey` field. */
  pubkey: string;
}

/** NIP-06 identity (account 0) for a 24-word mnemonic. */
export function identityFromMnemonic(mnemonic: string): NostrIdentity {
  const keys = nostrKeysFromMnemonic(mnemonic);
  return { privateKey: hexToBytes(keys.privKeyHex), pubkey: keys.pubKeyHex };
}

/**
 * The 24 Secret Combinations words for a Vault Key seed:
 * `mnemonic(SHA256(SHA256("vkbckp") || seed))`.
 */
export function vaultKeyBackupMnemonic(vaultKeySeed: Uint8Array): string {
  return mnemonic24FromSeed(deriveSubaccountSeed(vaultKeySeed, VAULT_KEY_BACKUP_SUBACCOUNT));
}

/** Identity that owns Vault Key records (kind 37801). */
export function vaultKeyBackupIdentity(vaultKeySeed: Uint8Array): NostrIdentity {
  return identityFromMnemonic(vaultKeyBackupMnemonic(vaultKeySeed));
}

/** Identity that owns associated-key records (kind 37802). */
export function keyIdentity(vaultKeySeed: Uint8Array): NostrIdentity {
  return identityFromMnemonic(mnemonic24FromSeed(vaultKeySeed));
}

/**
 * Converts the user's Secret Combinations into the 24-word mnemonic.
 *
 * Android shows each word as its one-based BIP-39 position (1–2048). This
 * accepts either those numbers or the words themselves, separated by spaces,
 * commas or newlines, and checks the BIP-39 checksum before any network call,
 * as `VaultKeyRecoveryService.mnemonicWords` does.
 */
export function mnemonicFromSecretCombinations(input: string): string {
  const tokens = input.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (tokens.length !== 24) {
    throw new Error(`Enter all 24 Secret Combination values (got ${tokens.length}).`);
  }
  const words = tokens.map((token) => {
    if (/^\d+$/.test(token)) {
      const position = Number(token);
      if (position < 1 || position > wordlist.length) {
        throw new Error(`Each Secret Combination value must be between 1 and ${wordlist.length}.`);
      }
      return wordlist[position - 1]!;
    }
    if (!wordlist.includes(token)) throw new Error(`"${token}" is not a BIP-39 word.`);
    return token;
  });
  const mnemonic = words.join(' ');
  if (!validateMnemonic(mnemonic, wordlist)) {
    throw new Error('These Secret Combinations fail the BIP-39 checksum. Check each value.');
  }
  return mnemonic;
}
