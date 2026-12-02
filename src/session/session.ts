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
import type { UnlockFailure, VaultState } from '../messages.js';
import type { StorageArea } from '../storage/area.js';
import { CorruptVaultKeyRecordError, readVaultKeyRecord } from '../storage/vault-key-record.js';
import { parseVaultKey } from '../crypto/ssh-key.js';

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
}

export type UnlockResult = { ok: true; state: VaultState } | { ok: false; failure: UnlockFailure; state: VaultState };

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
  // Serializes state changes within this worker instance, so an idle lock
  // cannot interleave with an unlock that is still decrypting.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SessionDeps) {
    this.decryptFingerprint = deps.decryptFingerprint ?? fingerprintOfVaultKey;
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

      const now = this.deps.now();
      const session: StoredSession = { passphrase, unlockedAt: now, lastActivityAt: now };
      await this.deps.session.set({ [SESSION_STORAGE_KEY]: session });
      await this.deps.scheduleIdleCheck(now + IDLE_LOCK_MS);
      const state: VaultState = { status: 'unlocked', fingerprint, idleLockAt: now + IDLE_LOCK_MS };
      this.deps.notifyStateChanged(state);
      return { ok: true, state };
    });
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
