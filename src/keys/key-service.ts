/**
 * Associated keys in the service worker: list and create.
 *
 * Follows Android's `KeyService` and `SetupService.addKey`
 * (`domain/KeyService.kt`, `domain/SetupService.kt` in `vault-kotlin`):
 * - Every request needs an unlocked session.
 * - Creating needs the Vault Key's backup quorum (Android's `setupComplete`):
 *   a key must never exist only on a device whose Vault Key backup is not
 *   in place. The backup runner saves quorum after a Vault Key run (or
 *   Recover VaultKey does, having just read a copy). Checked first, before any bcrypt work; Android checks it last,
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
 * After creating, the key's mandatory local backup is owed (Android's
 * `requireKeyLocalBackup`): the page copies the export without a passphrase
 * (`copyForLocalBackup`, only while owed) and the user pastes the saved copy
 * back (`confirmLocalBackup`), as in `LocalKeyBackupScreen`.
 *
 * Export (`exportKey`) is gated by the passphrase that protects that key,
 * as Android's `KeyService.verifyKeyPassphrase`: a restored key keeps the
 * passphrase it was made with, which may not be today's Vault Key passphrase.
 *
 * Remote backup is not done here: the service worker queues a targeted
 * backup job for the new key once it is stored (Android's
 * `SetupService.addKey` → `scheduleKeyConsolidation`; see
 * `src/backup/backup-runner.ts`).
 */
import { KeyParseError, marshalOpenSSHEd25519Key, PassphraseRequiredError, UnsupportedKdfRoundsError } from 'meltify-ts';
import type { KeyFailure, KeyList, KeySummary, VaultState } from '../messages.js';
import type { SessionManager } from '../session/session.js';
import { fingerprintOfVaultKey } from '../session/session.js';
import type { StorageArea } from '../storage/area.js';
import {
  addAssociatedKey,
  listAssociatedKeys,
  markKeyLocallyBackedUp,
  readAssociatedKey,
  readPendingLocalBackups,
  type AssociatedKeyRecord,
} from '../storage/associated-keys.js';
import { readVaultKeyBackupStatus } from '../storage/vault-key-backup-status.js';
import { DEFAULT_BCRYPT_ROUNDS, parseVaultKey } from '../crypto/ssh-key.js';
import { validateEncryptedKeyText } from '../onboarding/imported-key.js';
import { keyExportText } from './export-text.js';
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
  /**
   * Proves a key's passphrase by decrypting it; throws meltify's errors.
   * Injected so tests can skip bcrypt; production uses `openKeyContainer`.
   */
  openKey?(container: string, passphrase: string): void;
  /** Copies sensitive text and schedules its clear; returns when it clears. Production: `copySensitive`. */
  copySensitive(text: string): Promise<number>;
}

/** Decrypts a key container to prove its passphrase, then wipes the seed. */
export function openKeyContainer(container: string, passphrase: string): void {
  parseVaultKey(container, passphrase).seed.fill(0);
}

/** Byte-wise comparison that does not stop at the first difference, as Android's `MessageDigest.isEqual`. */
function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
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

  private readonly openKey: (container: string, passphrase: string) => void;

  constructor(private readonly deps: KeyServiceDeps) {
    this.decryptFingerprint = deps.decryptFingerprint ?? fingerprintOfVaultKey;
    this.generateContainer = deps.generateContainer ?? generateAssociatedKeyContainer;
    this.openKey = deps.openKey ?? openKeyContainer;
  }

  /**
   * Runs `task` while unlocked; maps "not unlocked" to `locked`. The task
   * answers with a value or a failure.
   */
  private async unlocked<T>(
    task: (vaultKey: { fingerprint: string; container: string }) => Promise<{ ok: true; value: T } | { ok: false; failure: KeyFailure }>,
  ): Promise<KeyResult<T>> {
    const { state, value } = await this.deps.session.whileUnlocked(({ vaultKey }) => task(vaultKey));
    if (value === null) return { ok: false, failure: { code: 'locked' }, state };
    return value.ok ? { ok: true, state, value: value.value } : { ok: false, failure: value.failure, state };
  }

  private async quorumReached(fingerprint: string): Promise<boolean> {
    return (await readVaultKeyBackupStatus(this.deps.local, fingerprint))?.quorumReached === true;
  }

  async listKeys(): Promise<KeyResult<KeyList>> {
    const { state, value } = await this.deps.session.whileUnlocked(async ({ vaultKey }) => {
      const { keys, skipped } = await listAssociatedKeys(this.deps.local);
      const ids = new Set(keys.map((key) => key.createdAt));
      return {
        keys: keys.map(summarizeKey),
        unreadable: skipped,
        canCreate: await this.quorumReached(vaultKey.fingerprint),
        // Only keys that exist: a pending ID without its key could never be confirmed.
        pendingLocalBackup: (await readPendingLocalBackups(this.deps.local)).filter((id) => ids.has(id)),
      };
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
        // The local backup is owed from the moment the key exists (Android's
        // `requireKeyLocalBackup`), written in the same storage call.
        await addAssociatedKey(this.deps.local, record, { pendingLocalBackup: true });
        return { ok: true, key: summarizeKey(record) };
      },
    );
    if (value === null) return { ok: false, failure: { code: 'locked' }, state };
    return value.ok ? { ok: true, state, value: value.key } : { ok: false, failure: value.failure, state };
  }

  /**
   * Export, gated by the passphrase protecting this key (Android's
   * `KeyDetailScreen` export actions after `verifyKeyPassphrase`). `qr`
   * returns the export text for the page to draw; `clipboard` copies it from
   * the worker, so the text never reaches the page, and clears it after 60 s.
   */
  exportKey(
    createdAt: number,
    passphrase: string,
    destination: 'clipboard' | 'qr',
  ): Promise<KeyResult<{ exportText: string } | { clipboardClearsAt: number }>> {
    return this.unlocked<{ exportText: string } | { clipboardClearsAt: number }>(async () => {
      const record = await readAssociatedKey(this.deps.local, createdAt);
      if (record === null) return { ok: false, failure: { code: 'key-not-found' } };
      if (passphrase.length === 0) return { ok: false, failure: { code: 'empty-passphrase' } };
      try {
        this.openKey(record.container, passphrase);
      } catch (error) {
        if (error instanceof UnsupportedKdfRoundsError) {
          return { ok: false, failure: { code: 'key-unsupported-rounds', declaredRounds: error.declaredRounds } };
        }
        if (error instanceof KeyParseError || error instanceof PassphraseRequiredError) {
          return { ok: false, failure: { code: 'wrong-key-passphrase' } };
        }
        throw error;
      }
      const exportText = keyExportText(record);
      if (destination === 'qr') return { ok: true, value: { exportText } };
      return this.copy(exportText);
    });
  }

  /**
   * Step 1 of the mandatory local backup (`LocalKeyBackupExportScreen`): copy
   * the export with no passphrase, as Android sends it to a notes app without
   * one. Allowed only while that key's local backup is owed, so it is never a
   * way around the export passphrase.
   */
  copyForLocalBackup(createdAt: number): Promise<KeyResult<{ clipboardClearsAt: number }>> {
    return this.unlocked(async () => {
      if (!(await readPendingLocalBackups(this.deps.local)).includes(createdAt)) {
        return { ok: false, failure: { code: 'local-backup-not-pending' } };
      }
      const record = await readAssociatedKey(this.deps.local, createdAt);
      if (record === null) return { ok: false, failure: { code: 'key-not-found' } };
      return this.copy(keyExportText(record));
    });
  }

  /**
   * Step 2 (`LocalKeyBackupConfirmScreen`, `LocalKeyBackupViewModel.confirmPastedKey`):
   * the pasted copy must be a supported encrypted key whose container equals
   * the stored one. Then the backup is confirmed.
   */
  confirmLocalBackup(createdAt: number, keyText: string): Promise<KeyResult<null>> {
    return this.unlocked(async () => {
      if (!(await readPendingLocalBackups(this.deps.local)).includes(createdAt)) {
        return { ok: false, failure: { code: 'local-backup-not-pending' } };
      }
      const record = await readAssociatedKey(this.deps.local, createdAt);
      if (record === null) return { ok: false, failure: { code: 'key-not-found' } };
      if (keyText.trim() === '') return { ok: false, failure: { code: 'backup-empty' } };
      const pasted = validateEncryptedKeyText(keyText);
      if (!pasted.ok) {
        return pasted.error.code === 'unsupported-rounds'
          ? { ok: false, failure: { code: 'key-unsupported-rounds', declaredRounds: pasted.error.declaredRounds } }
          : { ok: false, failure: { code: 'backup-invalid' } };
      }
      const stored = validateEncryptedKeyText(record.container);
      if (!stored.ok) return { ok: false, failure: { code: 'backup-unavailable' } };
      if (!sameText(pasted.container, stored.container)) return { ok: false, failure: { code: 'backup-mismatch' } };
      await markKeyLocallyBackedUp(this.deps.local, createdAt);
      return { ok: true, value: null };
    });
  }

  private async copy(text: string): Promise<{ ok: true; value: { clipboardClearsAt: number } } | { ok: false; failure: KeyFailure }> {
    try {
      return { ok: true, value: { clipboardClearsAt: await this.deps.copySensitive(text) } };
    } catch {
      return { ok: false, failure: { code: 'clipboard-failed' } };
    }
  }
}
