/**
 * The unlocked session and the idle lock.
 *
 * Rules (plan, "Session and lock rules"):
 * - Browser start: locked. Unlocking decrypts the stored Vault Key container
 *   with the entered passphrase; a successful decryption is the only check.
 * - While unlocked, the passphrase sits in `chrome.storage.session`: memory
 *   only, cleared when the browser exits, and kept when Chrome stops and
 *   restarts the service worker. Nothing is kept in worker variables, because
 *   the worker can be stopped at any moment.
 * - Idle lock: 5 minutes without user input in the app tab or popup. Pages
 *   report input with `activity` messages; background work never counts.
 *   The deadline is enforced twice: by a `chrome.alarms` alarm, and by a check
 *   at the start of every request, so a late or lost alarm can never extend a
 *   session.
 *
 * This module is plain logic with injected dependencies so it can be unit
 * tested in Node; `src/background/service-worker.ts` wires it to Chrome.
 */
import { KeyParseError, PassphraseRequiredError, sshFingerprintSha256, UnsupportedKdfRoundsError } from 'meltify-ts';
import type { ImportFailure, RecoverFailure, UnlockFailure, VaultState } from '../messages.js';
import { mnemonicFromSecretCombinations } from '../backup/identities.js';
import { recoverVaultKeyFromBackups, type RecoveryResult } from '../backup/vault-key-recovery.js';
import { markVaultKeyRecovered } from '../storage/vault-key-backup-status.js';
import type { StorageArea } from '../storage/area.js';
import { CorruptVaultKeyRecordError, readVaultKeyRecord, writeVaultKeyRecord, type VaultKeyRecord } from '../storage/vault-key-record.js';
import { parseVaultKey } from '../crypto/ssh-key.js';
import { validateImportedVaultKey } from '../onboarding/imported-key.js';
import { isPassphraseAcceptable } from '../onboarding/passphrase-policy.js';

export const IDLE_LOCK_MS = 5 * 60 * 1000;

/** Key in `chrome.storage.session` holding the unlocked session. */
export const SESSION_STORAGE_KEY = 'session';

interface StoredSession {
  passphrase: string;
  unlockedAt: number;
  lastActivityAt: number;
}

export interface SessionDeps {
  /** `chrome.storage.local`: the encrypted Vault Key record. */
  local: StorageArea;
  /** `chrome.storage.session`: the unlocked session, memory only. */
  session: StorageArea;
  now(): number;
  /** Arms (or re-arms) the single idle-lock alarm for the given time. */
  scheduleIdleCheck(at: number): Promise<void>;
  cancelIdleCheck(): Promise<void>;
  /** Tells open pages that the state changed; must not throw. */
  notifyStateChanged(state: VaultState): void;
  /**
   * Decrypts the container and returns its public key fingerprint. Injected so
   * unit tests can skip bcrypt; production uses `fingerprintOfVaultKey`.
   */
  decryptFingerprint?(container: string, passphrase: string): string;
  /**
   * Recover VaultKey's network lookup and ownership check. Injected so unit
   * tests need no network; production uses `recoverVaultKeyFromBackups`.
   */
  recoverFromBackups?(mnemonic: string, passphrase: string): Promise<RecoveryResult>;
}

export type UnlockResult = { ok: true; state: VaultState } | { ok: false; failure: UnlockFailure; state: VaultState };
export type ImportResult = { ok: true; state: VaultState } | { ok: false; failure: ImportFailure; state: VaultState };
export type RecoverResult = { ok: true; state: VaultState } | { ok: false; failure: RecoverFailure; state: VaultState };

/** Production `decryptFingerprint`: Android's work-factor band applies. */
export function fingerprintOfVaultKey(container: string, passphrase: string): string {
  const parsed = parseVaultKey(container, passphrase);
  // The seed is not needed to unlock; wipe it rather than wait for GC.
  parsed.seed.fill(0);
  return sshFingerprintSha256(parsed.publicKeyBlob);
}

function parseStoredSession(value: unknown): StoredSession | null {
  if (typeof value !== 'object' || value === null) return null;
  const s = value as Record<string, unknown>;
  if (typeof s.passphrase !== 'string' || typeof s.unlockedAt !== 'number' || typeof s.lastActivityAt !== 'number') {
    return null;
  }
  return { passphrase: s.passphrase, unlockedAt: s.unlockedAt, lastActivityAt: s.lastActivityAt };
}

export class SessionManager {
  private readonly decryptFingerprint: (container: string, passphrase: string) => string;
  private readonly recoverFromBackups: (mnemonic: string, passphrase: string) => Promise<RecoveryResult>;
  // Serializes state changes within this worker instance, so an idle lock
  // cannot interleave with an unlock that is still decrypting.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SessionDeps) {
    this.decryptFingerprint = deps.decryptFingerprint ?? fingerprintOfVaultKey;
    this.recoverFromBackups =
      deps.recoverFromBackups ?? ((mnemonic, passphrase) => recoverVaultKeyFromBackups(mnemonic, passphrase, { now: deps.now }));
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Current state; locks first if the idle deadline has passed. */
  getState(): Promise<VaultState> {
    return this.serialized(() => this.currentState());
  }

  unlock(passphrase: string): Promise<UnlockResult> {
    return this.serialized(async () => {
      const fail = async (failure: UnlockFailure): Promise<UnlockResult> => ({
        ok: false,
        failure,
        state: await this.currentState(),
      });
      if (passphrase.length === 0) return fail({ code: 'empty-passphrase' });

      let record;
      try {
        record = await readVaultKeyRecord(this.deps.local);
      } catch (error) {
        if (error instanceof CorruptVaultKeyRecordError) return fail({ code: 'corrupt-vault-key' });
        throw error;
      }
      if (record === null) return fail({ code: 'no-vault' });

      let fingerprint: string;
      try {
        fingerprint = this.decryptFingerprint(record.container, passphrase);
      } catch (error) {
        if (error instanceof UnsupportedKdfRoundsError) {
          return fail({ code: 'unsupported-rounds', declaredRounds: error.declaredRounds });
        }
        // meltify cannot tell a wrong passphrase from a damaged container (both
        // fail the check bytes), so both are reported as a wrong passphrase.
        if (error instanceof KeyParseError || error instanceof PassphraseRequiredError) {
          return fail({ code: 'wrong-passphrase' });
        }
        throw error;
      }
      // A container that decrypts but is not the key the record describes
      // means the record was tampered with or mixed up; refuse it.
      if (fingerprint !== record.fingerprint) return fail({ code: 'corrupt-vault-key' });

      return { ok: true, state: await this.startSession(fingerprint, passphrase) };
    });
  }

  /**
   * Paste VaultKey (Android's `OnboardingViewModel.performSetup`): checks the
   * key text and the passphrase policy, proves the passphrase by decrypting,
   * stores the encrypted container and starts an unlocked session.
   *
   * Every check the page already made is repeated here, because the worker is
   * the one that stores the key and must not depend on the page's checks.
   * Order: key text, then the passphrase policy (so a weak passphrase is
   * refused before any bcrypt work), then decryption.
   *
   * The Vault Key is backed up afterwards, not here: the service worker queues
   * a forced Vault Key run and a full key run once this succeeds
   * (`BackupRunner.onUnlocked`). Unlike Android's setup, which waits for
   * quorum before finishing, the extension opens at once and refuses Create
   * New Key until the run reaches quorum.
   */
  importVaultKey(keyText: string, passphrase: string): Promise<ImportResult> {
    return this.serialized(async () => {
      const fail = async (failure: ImportFailure): Promise<ImportResult> => ({
        ok: false,
        failure,
        state: await this.currentState(),
      });
      // Setup never overwrites a usable Vault Key, so a second tab cannot
      // replace the key the first one set up. A record that does not parse is
      // replaced: the state already shows it as `no-vault`, so refusing here
      // would leave the user with no way forward.
      let existing = null;
      try {
        existing = await readVaultKeyRecord(this.deps.local);
      } catch (error) {
        if (!(error instanceof CorruptVaultKeyRecordError)) throw error;
      }
      if (existing !== null) return fail({ code: 'vault-exists' });

      const key = validateImportedVaultKey(keyText);
      if (!key.ok) return fail(key.error);
      if (!isPassphraseAcceptable(passphrase)) return fail({ code: 'weak-passphrase' });

      let fingerprint: string;
      try {
        fingerprint = this.decryptFingerprint(key.container, passphrase);
      } catch (error) {
        // The rounds were checked above, so `UnsupportedKdfRoundsError` cannot
        // occur; anything that fails to decrypt is a wrong passphrase.
        if (error instanceof KeyParseError || error instanceof PassphraseRequiredError) {
          return fail({ code: 'wrong-passphrase' });
        }
        throw error;
      }

      // Stored only after the passphrase proved the key, as on Android: a key
      // nobody can open never reaches storage.
      await writeVaultKeyRecord(this.deps.local, { version: 1, container: key.container, fingerprint });
      return { ok: true, state: await this.startSession(fingerprint, passphrase) };
    });
  }

  /**
   * Recover VaultKey (Android's `RecoverVaultKeyViewModel.recover` and
   * `VaultKeyRecoveryService.recover`): checks the Secret Combinations and
   * the passphrase policy, finds the Vault Key's backup, stores it and starts
   * an unlocked session.
   *
   * Order: an existing Vault Key, then the combinations (range and BIP-39
   * checksum), then the passphrase policy, all before any network work, as on
   * Android. The lookup can take tens of seconds, so it runs outside the
   * serialized queue: state requests and the idle lock are never held up by
   * the network. Storing then runs serialized and checks again that no Vault
   * Key appeared meanwhile, for example from setup in another tab.
   */
  async recoverVaultKey(combinations: number[], passphrase: string): Promise<RecoverResult> {
    const fail = async (failure: RecoverFailure): Promise<RecoverResult> => ({
      ok: false,
      failure,
      state: await this.getState(),
    });
    if (await this.hasUsableVaultKey()) return fail({ code: 'vault-exists' });

    let mnemonic: string;
    try {
      mnemonic = mnemonicFromSecretCombinations(combinations.join(' '));
    } catch {
      return fail({ code: 'invalid-combinations' });
    }
    // The recovered key's passphrase protects copies that leave the device,
    // so recovery applies the same policy as setup (Android does too).
    if (!isPassphraseAcceptable(passphrase)) return fail({ code: 'weak-passphrase' });

    const found = await this.recoverFromBackups(mnemonic, passphrase);
    if (!found.ok) return fail(found.failure);

    return this.serialized(async () => {
      if (await this.hasUsableVaultKey()) {
        return { ok: false, failure: { code: 'vault-exists' }, state: await this.currentState() } as RecoverResult;
      }
      await writeVaultKeyRecord(this.deps.local, { version: 1, container: found.container, fingerprint: found.fingerprint });
      // The copy was just read from a backup, so quorum counts as reached and
      // a backup run is due to check every source (Android's behavior).
      await markVaultKeyRecovered(this.deps.local, found.fingerprint);
      return { ok: true, state: await this.startSession(found.fingerprint, passphrase) } as RecoverResult;
    });
  }

  /**
   * Runs `task` only while the session is unlocked, inside the serialized
   * queue, so an idle lock or a lock request cannot happen halfway through it.
   * Returns `null` as the value when the session is not unlocked (the task
   * does not run). The passphrase is the one proven at unlock; the task must
   * not keep it.
   */
  whileUnlocked<T>(
    task: (unlocked: { state: Extract<VaultState, { status: 'unlocked' }>; passphrase: string; vaultKey: VaultKeyRecord }) => Promise<T>,
  ): Promise<{ state: VaultState; value: T | null }> {
    return this.serialized(async () => {
      const state = await this.currentState();
      if (state.status !== 'unlocked') return { state, value: null };
      const session = await this.readSession();
      const vaultKey = await readVaultKeyRecord(this.deps.local);
      // `currentState` just found both; a null here would mean storage changed underneath.
      if (session === null || vaultKey === null) return { state: await this.lockNow(), value: null };
      return { state, value: await task({ state, passphrase: session.passphrase, vaultKey }) };
    });
  }

  /** Whether a valid Vault Key record is stored. An unparseable one does not count. */
  private async hasUsableVaultKey(): Promise<boolean> {
    try {
      return (await readVaultKeyRecord(this.deps.local)) !== null;
    } catch (error) {
      if (error instanceof CorruptVaultKeyRecordError) return false;
      throw error;
    }
  }

  /** Puts the proven passphrase in session storage and arms the idle lock. */
  private async startSession(fingerprint: string, passphrase: string): Promise<VaultState> {
    const now = this.deps.now();
    const session: StoredSession = { passphrase, unlockedAt: now, lastActivityAt: now };
    await this.deps.session.set({ [SESSION_STORAGE_KEY]: session });
    await this.deps.scheduleIdleCheck(now + IDLE_LOCK_MS);
    const state: VaultState = { status: 'unlocked', fingerprint, idleLockAt: now + IDLE_LOCK_MS };
    this.deps.notifyStateChanged(state);
    return state;
  }

  lock(): Promise<VaultState> {
    return this.serialized(() => this.lockNow());
  }

  /** User input in a page. Ignored while locked. Never re-arms the alarm. */
  recordActivity(): Promise<VaultState> {
    return this.serialized(async () => {
      const state = await this.currentState();
      if (state.status !== 'unlocked') return state;
      const session = await this.readSession();
      if (session === null) return state;
      const now = this.deps.now();
      await this.deps.session.set({ [SESSION_STORAGE_KEY]: { ...session, lastActivityAt: now } });
      return { ...state, idleLockAt: now + IDLE_LOCK_MS };
    });
  }

  /**
   * The idle alarm fired. Locks if the deadline passed; otherwise activity
   * moved the deadline, so the alarm is re-armed for the new one. Re-arming
   * here instead of on every activity message keeps alarm churn low.
   */
  onIdleAlarm(): Promise<void> {
    return this.serialized(async () => {
      const state = await this.currentState();
      if (state.status === 'unlocked') await this.deps.scheduleIdleCheck(state.idleLockAt);
      else await this.deps.cancelIdleCheck();
    });
  }

  /** Browser start. Session storage is already empty; this also clears a stale alarm. */
  onBrowserStartup(): Promise<void> {
    return this.serialized(async () => {
      await this.lockNow();
    });
  }

  private async readSession(): Promise<StoredSession | null> {
    return parseStoredSession((await this.deps.session.get(SESSION_STORAGE_KEY))[SESSION_STORAGE_KEY]);
  }

  private async currentState(): Promise<VaultState> {
    let record;
    try {
      record = await readVaultKeyRecord(this.deps.local);
    } catch (error) {
      if (!(error instanceof CorruptVaultKeyRecordError)) throw error;
      // Without a usable record nothing can be unlocked; show the setup state.
      record = null;
    }
    const session = await this.readSession();
    if (record === null) {
      if (session !== null) await this.lockNow();
      return { status: 'no-vault' };
    }
    if (session === null) return { status: 'locked', fingerprint: record.fingerprint };

    const idleLockAt = session.lastActivityAt + IDLE_LOCK_MS;
    if (this.deps.now() >= idleLockAt) return this.lockNow();
    return { status: 'unlocked', fingerprint: record.fingerprint, idleLockAt };
  }

  /**
   * Clears every session value (the passphrase included) and the alarm.
   * Clearing the whole area, rather than one key, means anything a later
   * milestone adds to session storage is wiped on lock too.
   */
  private async lockNow(): Promise<VaultState> {
    const hadSession = (await this.readSession()) !== null;
    await this.deps.session.clear();
    await this.deps.cancelIdleCheck();
    let record = null;
    try {
      record = await readVaultKeyRecord(this.deps.local);
    } catch (error) {
      if (!(error instanceof CorruptVaultKeyRecordError)) throw error;
    }
    const state: VaultState = record === null ? { status: 'no-vault' } : { status: 'locked', fingerprint: record.fingerprint };
    if (hadSession) this.deps.notifyStateChanged(state);
    return state;
  }
}
