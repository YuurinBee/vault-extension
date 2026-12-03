/**
 * Associated keys in the service worker: list and create.
 *
 * Follows Android's `KeyService` and `SetupService.addKey`
 * (`domain/KeyService.kt`, `domain/SetupService.kt` in `vault-kotlin`):
 * - Every request needs an unlocked session.
 * - Creating needs the Vault Key's backup quorum (Android's `setupComplete`):
 *   a key must never exist only on a device whose Vault Key backup is not
 *   in place. Checked first, before any bcrypt work; Android checks it last,
 *   after generating, so only the order of refusals differs.
 * - The Vault Key passphrase is entered again and proven by decrypting the
 *   stored Vault Key, then used to encrypt the new key, as Android does. A key
 *   made here therefore opens with the Vault Key passphrase on both apps.
 * - Name rules and the 99-key ceiling from `src/keys/key-name.ts`.
 * - Container: Ed25519, `aes256-ctr` + bcrypt at 128 rounds, comment = the
 *   creation ID in decimal (`SshKeyCodec.generateEncrypted`), stored as one
 *   line of Base64 (`normalizeToSingleLineBase64`). Android pads the private
 *   section with a full block when it is already aligned and meltify does
 *   not; with a 16-digit ID comment the section is 147 bytes, never aligned,
 *   so both write the same padding.
 *
 * Not done yet, unlike Android: backing the new key up to the relays and
 * Brave Sync (associated-key writers, M4) and the mandatory local backup
 * step after creation (M3, with export).
 */
import { KeyParseError, marshalOpenSSHEd25519Key, PassphraseRequiredError } from 'meltify-ts';
import type { KeyFailure, KeyList, KeySummary, VaultState } from '../messages.js';
import type { SessionManager } from '../session/session.js';
import { fingerprintOfVaultKey } from '../session/session.js';
import type { StorageArea } from '../storage/area.js';
import { addAssociatedKey, listAssociatedKeys, type AssociatedKeyRecord } from '../storage/associated-keys.js';
import { readVaultKeyBackupStatus } from '../storage/vault-key-backup-status.js';
import { DEFAULT_BCRYPT_ROUNDS } from '../crypto/ssh-key.js';
import { nextCreatedAt } from './key-id.js';
import { checkKeyName, MAX_ASSOCIATED_KEYS } from './key-name.js';
import { readKeyPublicInfo } from './public-info.js';

export type KeyResult<T> = { ok: true; state: VaultState; value: T } | { ok: false; failure: KeyFailure; state: VaultState };

export interface KeyServiceDeps {
  local: StorageArea;
  session: SessionManager;
  now(): number;
  /** Proves the passphrase by decrypting the Vault Key; returns its fingerprint. Injected so tests can skip bcrypt. */
  decryptFingerprint?(container: string, passphrase: string): string;
  /** Builds a new encrypted container. Injected so tests can skip bcrypt. */
  generateContainer?(createdAt: number, passphrase: string): string;
}

/**
 * A fresh Ed25519 key as an encrypted OpenSSH container, one line of Base64.
 * Any 32 bytes are a valid Ed25519 seed, so the seed is taken straight from
 * the platform's secure generator, and wiped after use.
 */
export function generateAssociatedKeyContainer(createdAt: number, passphrase: string): string {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  try {
    return marshalOpenSSHEd25519Key(seed, passphrase, { rounds: DEFAULT_BCRYPT_ROUNDS, comment: String(createdAt) }).keyBodyB64;
  } finally {
    seed.fill(0);
  }
}

export function summarizeKey(record: AssociatedKeyRecord): KeySummary {
  const info = readKeyPublicInfo(record.container);
  return {
    createdAt: record.createdAt,
    keyName: record.keyName,
    publicKey: info?.publicKey ?? null,
    fingerprint: info?.fingerprint ?? null,
    rounds: info?.rounds ?? null,
  };
}

export class KeyService {
  private readonly decryptFingerprint: (container: string, passphrase: string) => string;
  private readonly generateContainer: (createdAt: number, passphrase: string) => string;

  constructor(private readonly deps: KeyServiceDeps) {
    this.decryptFingerprint = deps.decryptFingerprint ?? fingerprintOfVaultKey;
    this.generateContainer = deps.generateContainer ?? generateAssociatedKeyContainer;
  }

  private async quorumReached(fingerprint: string): Promise<boolean> {
    return (await readVaultKeyBackupStatus(this.deps.local, fingerprint))?.quorumReached === true;
  }

  async listKeys(): Promise<KeyResult<KeyList>> {
    const { state, value } = await this.deps.session.whileUnlocked(async ({ vaultKey }) => {
      const { keys, skipped } = await listAssociatedKeys(this.deps.local);
      return { keys: keys.map(summarizeKey), unreadable: skipped, canCreate: await this.quorumReached(vaultKey.fingerprint) };
    });
    return value === null ? { ok: false, failure: { code: 'locked' }, state } : { ok: true, state, value };
  }

  async createKey(keyName: string, passphrase: string): Promise<KeyResult<KeySummary>> {
    const { state, value } = await this.deps.session.whileUnlocked(
      async ({ vaultKey }): Promise<{ ok: true; key: KeySummary } | { ok: false; failure: KeyFailure }> => {
        if (!(await this.quorumReached(vaultKey.fingerprint))) return { ok: false, failure: { code: 'vault-key-backup-pending' } };
        if (passphrase.length === 0) return { ok: false, failure: { code: 'empty-passphrase' } };

        // The passphrase must open the stored Vault Key, and that key must be
        // the one the record describes, before it protects a new key.
        let fingerprint: string;
        try {
          fingerprint = this.decryptFingerprint(vaultKey.container, passphrase);
        } catch (error) {
          if (error instanceof KeyParseError || error instanceof PassphraseRequiredError) {
            return { ok: false, failure: { code: 'wrong-passphrase' } };
          }
          throw error;
        }
        if (fingerprint !== vaultKey.fingerprint) return { ok: false, failure: { code: 'wrong-passphrase' } };

        const name = checkKeyName(keyName);
        if (!name.ok) return { ok: false, failure: { code: 'invalid-key-name', reason: name.error } };

        const { keys } = await listAssociatedKeys(this.deps.local);
        if (keys.length >= MAX_ASSOCIATED_KEYS) return { ok: false, failure: { code: 'key-limit' } };

        const createdAt = nextCreatedAt(
          keys.map((key) => key.createdAt),
          this.deps.now(),
        );
        const record: AssociatedKeyRecord = {
          version: 1,
          createdAt,
          container: this.generateContainer(createdAt, passphrase),
          keyName: name.name,
        };
        await addAssociatedKey(this.deps.local, record);
        return { ok: true, key: summarizeKey(record) };
      },
    );
    if (value === null) return { ok: false, failure: { code: 'locked' }, state };
    return value.ok ? { ok: true, state, value: value.key } : { ok: false, failure: value.failure, state };
  }
}
