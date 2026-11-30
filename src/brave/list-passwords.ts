/**
 * Lists the decrypted password records of one Brave Sync chain on one
 * endpoint, without ever writing to it.
 *
 * Mirrors the read half of Android's `BravePasswordService.list`, with one
 * deliberate difference: when the chain has no Nigori record, Android commits
 * one before listing. A reader must never write, so this reports
 * `chainInitialized: false` instead, which means "nothing is stored here".
 *
 * Errors throw. A failed request must never look like an empty chain, so this
 * depends on brave-sync-ts throwing on GET_UPDATES failures (branch
 * `fix/get-updates-errors`, after v1.0.3).
 */
import {
  deriveEd25519Keypair,
  deriveNigoriKeys,
  fetchNigoriSettings,
  fetchPasswords,
  generateAuthToken,
  getClientId,
  seedPhraseToBytes,
  BRAVE_SYNC_CONSTANTS,
  type PasswordEntry,
} from 'brave-sync-ts';

/** Android's default Brave Sync sources (`DefaultBackupSources` in `BackupSources.kt`). */
export const DEFAULT_BRAVE_ENDPOINTS = [
  'https://litesync1.zentext.me/litesync',
  'https://litesync2.nostr.box/litesync',
] as const;

export interface BraveListResult {
  /** False when the server answered and the chain has no Nigori: nothing was ever stored. */
  chainInitialized: boolean;
  passwords: PasswordEntry[];
  /** Records whose payload failed MAC or decryption with this chain's keys. */
  decryptionFailures: number;
}

export type BraveLister = (endpoint: string, syncCode: string) => Promise<BraveListResult>;

export const listBravePasswords: BraveLister = async (endpoint, syncCode) => {
  // Only the first 24 words feed these derivations; the 25th is ignored.
  const { publicKey, privateKey } = await deriveEd25519Keypair(seedPhraseToBytes(syncCode));
  const options = {
    serverUrl: endpoint,
    // Brave's public protocol constant, the same one Android sends; not a credential.
    serviceKey: BRAVE_SYNC_CONSTANTS.SERVICE_KEY,
    clientId: getClientId(publicKey),
    authToken: await generateAuthToken(privateKey, publicKey),
  };
  privateKey.fill(0);

  const nigori = await fetchNigoriSettings(options);
  if (nigori === null) return { chainInitialized: false, passwords: [], decryptionFailures: 0 };

  const { encryptionKey, macKey } = deriveNigoriKeys(syncCode, nigori.keyDerivationMethod, nigori.salt);
  try {
    const result = await fetchPasswords(options, encryptionKey, macKey);
    if (!result.success) throw new Error(result.error ?? 'Brave Sync password list failed');
    return { chainInitialized: true, passwords: result.passwords, decryptionFailures: result.decryptionFailures };
  } finally {
    encryptionKey.fill(0);
    macKey.fill(0);
  }
};
