/**
 * The public facts about a stored key, read without its passphrase.
 *
 * Mirrors `formatSshPublicKey`, `formatSshFingerprint` and `formatKdfRounds`
 * (`ui/keys/KeyDetailScreen.kt` in `vault-kotlin`), which read the
 * unencrypted header of the container (`SshKeyCodec.publicKeyFromEncryptedPrivateKey`,
 * `bcryptKdfRounds`). As on Android, none of this is stored: a value kept
 * beside its container could drift from it, so it is derived when shown.
 *
 * The header is not authenticated by the passphrase. Someone who can edit the
 * browser profile could pair another public key with a container; that only
 * misleads the display, never decryption, which re-derives the key from the seed.
 */
import { decodeOpenSSHPem, sshFingerprintSha256 } from 'meltify-ts';
import { toOpenSshPem } from '../crypto/ssh-key.js';
import { readContainerHeader } from '../onboarding/imported-key.js';

export interface KeyPublicInfo {
  /** `ssh-ed25519 <Base64 blob>`, with no comment, as Android shows it. */
  publicKey: string;
  /** `SHA256:` fingerprint of the public key blob, as `ssh-keygen -E sha256` prints it. */
  fingerprint: string;
  /** Declared bcrypt work factor. */
  rounds: number;
}

const ED25519 = 'ssh-ed25519';

/**
 * True when `blob` is exactly `string("ssh-ed25519") || string(32 bytes)`,
 * Android's `readPublicBlob` check.
 */
function isEd25519PublicBlob(blob: Uint8Array): boolean {
  const name = new TextEncoder().encode(ED25519);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  if (blob.length !== 4 + name.length + 4 + 32) return false;
  if (view.getUint32(0) !== name.length || name.some((byte, i) => blob[4 + i] !== byte)) return false;
  return view.getUint32(4 + name.length) === 32;
}

/**
 * Public key, fingerprint and rounds of an encrypted container, or `null`
 * when its header cannot be read (Android shows "Unavailable" then).
 */
export function readKeyPublicInfo(container: string): KeyPublicInfo | null {
  try {
    const { der } = decodeOpenSSHPem(toOpenSshPem(container));
    const header = readContainerHeader(der);
    if (header === null || !isEd25519PublicBlob(header.publicKeyBlob)) return null;
    return {
      publicKey: `${ED25519} ${btoa(String.fromCharCode(...header.publicKeyBlob))}`,
      fingerprint: sshFingerprintSha256(header.publicKeyBlob),
      rounds: header.rounds,
    };
  } catch {
    return null;
  }
}
