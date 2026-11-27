/**
 * Standard NIP-44 v2 encryption, as Android (Quartz) implements it.
 *
 * Always use these functions instead of calling `nostr-tools/nip44` directly.
 * nostr-tools 2.23 also implements a non-standard "extended" format for
 * plaintexts over 65,535 bytes (a 4-byte length prefix). The official NIP-44
 * v2 vectors reject such messages, and Android cannot decrypt them, so writing
 * one would create a backup that only the extension can read. These wrappers
 * keep the extension inside the standard 1–65,535-byte range in both
 * directions.
 */
import * as nip44 from 'nostr-tools/nip44';

/** Smallest and largest plaintext, in UTF-8 bytes, that standard NIP-44 v2 allows. */
export const NIP44_MIN_PLAINTEXT_BYTES = 1;
export const NIP44_MAX_PLAINTEXT_BYTES = 65_535;

const encoder = new TextEncoder();

function assertStandardLength(plaintext: string): void {
  const length = encoder.encode(plaintext).length;
  if (length < NIP44_MIN_PLAINTEXT_BYTES || length > NIP44_MAX_PLAINTEXT_BYTES) {
    throw new RangeError(
      `NIP-44 v2 plaintext must be ${NIP44_MIN_PLAINTEXT_BYTES}–${NIP44_MAX_PLAINTEXT_BYTES} bytes, got ${length}`,
    );
  }
}

/** Derives the shared conversation key between our private key and a peer's x-only public key (hex). */
export function getConversationKey(privateKey: Uint8Array, publicKeyHex: string): Uint8Array {
  return nip44.v2.utils.getConversationKey(privateKey, publicKeyHex);
}

/**
 * Encrypts `plaintext`. `nonce` is for tests only; production calls must omit
 * it so nostr-tools draws a fresh random 32-byte nonce.
 */
export function encrypt(plaintext: string, conversationKey: Uint8Array, nonce?: Uint8Array): string {
  assertStandardLength(plaintext);
  return nip44.v2.encrypt(plaintext, conversationKey, nonce);
}

/** Decrypts a payload, rejecting anything Android could not have produced. */
export function decrypt(payload: string, conversationKey: Uint8Array): string {
  const plaintext = nip44.v2.decrypt(payload, conversationKey);
  // Rejects extended-format payloads after decryption.
  assertStandardLength(plaintext);
  return plaintext;
}
