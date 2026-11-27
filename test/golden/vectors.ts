/**
 * Loads the Android golden vectors straight from the `vault-kotlin` checkout.
 *
 * The vectors are read in place rather than copied into this repository so the
 * Android app stays the single source of truth: if Android regenerates them,
 * these tests pick up the change on the next run instead of silently testing a
 * stale copy. Set `VAULT_KOTLIN_DIR` when the checkout is not a sibling folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const vaultKotlinDir = resolve(process.env.VAULT_KOTLIN_DIR ?? resolve(repoRoot, '../vault-kotlin'));
const goldenDir = resolve(vaultKotlinDir, 'app/src/test/resources/golden');

function loadJson<T>(name: string): T {
  const path = resolve(goldenDir, name);
  // Fail loudly: a missing checkout must never look like a passing gate.
  if (!existsSync(path)) {
    throw new Error(
      `Golden vector file not found: ${path}. Clone vault-kotlin next to this repository or set VAULT_KOTLIN_DIR.`,
    );
  }
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Shape of `crypto-vectors.json`; see that folder's README.md for field meanings. */
export interface CryptoVectors {
  keys: { unencryptedEd25519Pem: string; encryptedEd25519Pem: string };
  vectors: Array<{
    label: string;
    sshKeyPem: string;
    passphrase: string | null;
    seedHex: string;
    ed25519PubkeyHex: string;
    sshFingerprint: string;
    mnemonic24: string;
    mnemonic12: string;
    nostrNip06: { pubkey: string; privkey: string; npub: string; nsec: string };
  }>;
  nip44: {
    conversationKey_sk1_pub2: string;
    self: {
      privkey: string;
      pubkey: string;
      conversationKey: string;
      samplePlaintext: string;
      sampleCiphertext: string;
    };
  };
}

/** Shape of the official NIP-44 v2 vectors (paulmillr/nip44). */
export interface Nip44Vectors {
  v2: {
    valid: {
      get_conversation_key: Array<{ sec1: string; pub2: string; conversation_key: string }>;
      calc_padded_len: Array<[number, number]>;
      encrypt_decrypt: Array<{
        sec1: string;
        sec2: string;
        conversation_key: string;
        nonce: string;
        plaintext: string;
        payload: string;
      }>;
      encrypt_decrypt_long_msg: Array<{
        conversation_key: string;
        nonce: string;
        pattern: string;
        repeat: number;
        plaintext_sha256: string;
        payload_sha256: string;
      }>;
    };
    invalid: {
      encrypt_msg_lengths: number[];
      get_conversation_key: Array<{ sec1: string; pub2: string; note: string }>;
      decrypt: Array<{ conversation_key: string; nonce: string; plaintext: string; payload: string; note: string }>;
    };
  };
}

/**
 * The test-only passphrase protecting `keys.encryptedEd25519Pem`. It is
 * documented in the vector README and is not a real secret.
 */
export const ENCRYPTED_FIXTURE_PASSPHRASE = 'phase1-test-passphrase';

export const cryptoVectors = loadJson<CryptoVectors>('crypto-vectors.json');
export const nip44Vectors = loadJson<Nip44Vectors>('nip44.vectors.json');
