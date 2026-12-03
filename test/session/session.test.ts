import { describe, expect, it, vi } from 'vitest';
import type { RecoveryResult } from '../../src/backup/vault-key-recovery.js';
import { VAULT_KEY_BACKUP_STATUS_KEY } from '../../src/storage/vault-key-backup-status.js';
import type { VaultState } from '../../src/messages.js';
import {
  fingerprintOfVaultKey,
  IDLE_LOCK_MS,
  SESSION_STORAGE_KEY,
  SessionManager,
  type SessionDeps,
} from '../../src/session/session.js';
import { MemoryStorageArea } from '../../src/storage/area.js';
import { VAULT_KEY_STORAGE_KEY, type VaultKeyRecord } from '../../src/storage/vault-key-record.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';
import { decodeOpenSSHPem, KeyParseError, UnsupportedKdfRoundsError } from 'meltify-ts';

const FINGERPRINT = 'SHA256:test-fingerprint';
const PASSPHRASE = 'correct horse battery staple';
const START = Date.UTC(2026, 10, 30, 12);

/**
 * A SessionManager over in-memory storage, a settable clock, a recorded alarm
 * and a fake decryption (real bcrypt is covered once, below).
 */
function setup(options: { withVault?: boolean; decrypt?: SessionDeps['decryptFingerprint'] } = {}) {
  const local = new MemoryStorageArea();
  const session = new MemoryStorageArea();
  const clock = { now: START };
  const alarm: { at: number | null } = { at: null };
  const notifications: VaultState[] = [];
  if (options.withVault ?? true) {
    const record: VaultKeyRecord = { version: 1, container: 'CONTAINER', fingerprint: FINGERPRINT };
    void local.set({ [VAULT_KEY_STORAGE_KEY]: record });
  }
  const manager = new SessionManager({
    local,
    session,
    now: () => clock.now,
    scheduleIdleCheck: async (at) => {
      alarm.at = at;
    },
    cancelIdleCheck: async () => {
      alarm.at = null;
    },
    notifyStateChanged: (state) => notifications.push(state),
    decryptFingerprint:
      options.decrypt ??
      ((container, passphrase) => {
        if (container !== 'CONTAINER') throw new KeyParseError('could not parse key');
        if (passphrase !== PASSPHRASE) throw new KeyParseError('incorrect passphrase or corrupted key');
        return FINGERPRINT;
      }),
  });
  return { manager, local, session, clock, alarm, notifications };
}

describe('SessionManager', () => {
  it('starts locked when a Vault Key is stored, and reports no vault otherwise', async () => {
    expect(await setup().manager.getState()).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
    expect(await setup({ withVault: false }).manager.getState()).toEqual({ status: 'no-vault' });
  });

  it('unlocks with the right passphrase, keeps it in session storage only, and arms the idle alarm', async () => {
    const { manager, local, session, alarm, notifications } = setup();
    const result = await manager.unlock(PASSPHRASE);
    const unlocked = { status: 'unlocked', fingerprint: FINGERPRINT, idleLockAt: START + IDLE_LOCK_MS };
    expect(result).toEqual({ ok: true, state: unlocked });
    expect(session.data.get(SESSION_STORAGE_KEY)).toEqual({ passphrase: PASSPHRASE, unlockedAt: START, lastActivityAt: START });
    expect(JSON.stringify([...local.data])).not.toContain(PASSPHRASE);
    expect(alarm.at).toBe(START + IDLE_LOCK_MS);
    expect(notifications).toEqual([unlocked]);
  });

  it.each([
    ['a wrong passphrase', 'wrong', { code: 'wrong-passphrase' }],
    ['an empty passphrase', '', { code: 'empty-passphrase' }],
  ])('refuses %s and stays locked', async (_name, passphrase, failure) => {
    const { manager, session, alarm, notifications } = setup();
    expect(await manager.unlock(passphrase)).toEqual({
      ok: false,
      failure,
      state: { status: 'locked', fingerprint: FINGERPRINT },
    });
    expect(session.data.size).toBe(0);
    expect(alarm.at).toBeNull();
    expect(notifications).toEqual([]);
  });

  it('refuses to unlock without a stored Vault Key', async () => {
    const { manager } = setup({ withVault: false });
    expect(await manager.unlock(PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'no-vault' } });
  });

  it('reports the declared work factor when it is outside 128–8192', async () => {
    const { manager } = setup({
      decrypt: () => {
        throw new UnsupportedKdfRoundsError(16, 128, 8192);
      },
    });
    expect(await manager.unlock(PASSPHRASE)).toMatchObject({
      ok: false,
      failure: { code: 'unsupported-rounds', declaredRounds: 16 },
    });
  });

  it('refuses a container that decrypts to a different key than the record describes', async () => {
    const { manager, session } = setup({ decrypt: () => 'SHA256:some-other-key' });
    expect(await manager.unlock(PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'corrupt-vault-key' } });
    expect(session.data.size).toBe(0);
  });

  it('treats an invalid stored record as no vault and refuses to unlock it', async () => {
    const { manager, local } = setup();
    await local.set({ [VAULT_KEY_STORAGE_KEY]: { version: 99 } });
    expect(await manager.getState()).toEqual({ status: 'no-vault' });
    expect(await manager.unlock(PASSPHRASE)).toMatchObject({ ok: false, failure: { code: 'corrupt-vault-key' } });
  });

  it('lets unexpected decryption errors propagate instead of calling them a wrong passphrase', async () => {
    const { manager } = setup({
      decrypt: () => {
        throw new TypeError('bug');
      },
    });
    await expect(manager.unlock(PASSPHRASE)).rejects.toThrow('bug');
  });

  it('locks on request: wipes session storage and the alarm, and notifies pages', async () => {
    const { manager, session, alarm, notifications } = setup();
    await manager.unlock(PASSPHRASE);
    await session.set({ somethingAddedLater: 1 });
    expect(await manager.lock()).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
    expect(session.data.size).toBe(0);
    expect(alarm.at).toBeNull();
    expect(notifications.at(-1)).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
  });

  it('does not notify when locking an already locked session', async () => {
    const { manager, notifications } = setup();
    await manager.lock();
    expect(notifications).toEqual([]);
  });

  describe('idle lock after 5 minutes without use', () => {
    it('stays unlocked just before the deadline and locks at it, even before the alarm fires', async () => {
      const { manager, clock, session } = setup();
      await manager.unlock(PASSPHRASE);
      clock.now = START + IDLE_LOCK_MS - 1;
      expect((await manager.getState()).status).toBe('unlocked');
      clock.now = START + IDLE_LOCK_MS;
      expect(await manager.getState()).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
      expect(session.data.size).toBe(0);
    });

    it('moves the deadline on activity', async () => {
      const { manager, clock } = setup();
      await manager.unlock(PASSPHRASE);
      clock.now = START + 4 * 60_000;
      expect(await manager.recordActivity()).toMatchObject({ status: 'unlocked', idleLockAt: clock.now + IDLE_LOCK_MS });
      clock.now = START + IDLE_LOCK_MS + 60_000;
      expect((await manager.getState()).status).toBe('unlocked');
    });

    it('ignores activity while locked, and activity cannot revive an expired session', async () => {
      const { manager, clock, session } = setup();
      expect(await manager.recordActivity()).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
      await manager.unlock(PASSPHRASE);
      clock.now = START + IDLE_LOCK_MS;
      expect(await manager.recordActivity()).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
      expect(session.data.size).toBe(0);
    });

    it('re-arms the alarm for the moved deadline when it fires early', async () => {
      const { manager, clock, alarm } = setup();
      await manager.unlock(PASSPHRASE);
      clock.now = START + 3 * 60_000;
      await manager.recordActivity();
      expect(alarm.at).toBe(START + IDLE_LOCK_MS); // activity does not touch the alarm
      clock.now = START + IDLE_LOCK_MS;
      await manager.onIdleAlarm();
      expect(alarm.at).toBe(START + 3 * 60_000 + IDLE_LOCK_MS);
      expect((await manager.getState()).status).toBe('unlocked');
    });

    it('locks and notifies when the alarm fires after the deadline', async () => {
      const { manager, clock, alarm, notifications } = setup();
      await manager.unlock(PASSPHRASE);
      clock.now = START + IDLE_LOCK_MS + 30_000;
      await manager.onIdleAlarm();
      expect(alarm.at).toBeNull();
      expect(notifications.at(-1)).toEqual({ status: 'locked', fingerprint: FINGERPRINT });
    });
  });

  it('survives a service-worker restart: a new manager over the same storage is still unlocked', async () => {
    const first = setup();
    await first.manager.unlock(PASSPHRASE);
    const restarted = new SessionManager({
      local: first.local,
      session: first.session,
      now: () => first.clock.now,
      scheduleIdleCheck: async () => {},
      cancelIdleCheck: async () => {},
      notifyStateChanged: () => {},
      decryptFingerprint: () => {
        throw new Error('a restart must not need the passphrase again');
      },
    });
    expect((await restarted.getState()).status).toBe('unlocked');
  });

  it('locks on browser startup', async () => {
    const { manager, session, alarm } = setup();
    await manager.unlock(PASSPHRASE);
    await manager.onBrowserStartup();
    expect(session.data.size).toBe(0);
    expect(alarm.at).toBeNull();
  });

  it('serializes an idle lock behind an unlock that is still in progress', async () => {
    const { manager, clock } = setup();
    // Both calls start together; the lock must observe the finished unlock.
    const unlock = manager.unlock(PASSPHRASE);
    const lock = manager.lock();
    expect((await unlock).ok).toBe(true);
    expect((await lock).status).toBe('locked');
    clock.now += 1;
    expect((await manager.getState()).status).toBe('locked');
  });
});

describe('fingerprintOfVaultKey (real decryption)', () => {
  const [vector] = cryptoVectors.vectors;

  it('opens the Android golden key and returns its fingerprint', () => {
    expect(fingerprintOfVaultKey(cryptoVectors.keys.encryptedEd25519Pem, ENCRYPTED_FIXTURE_PASSPHRASE)).toBe(
      vector!.sshFingerprint,
    );
  });

  it('throws KeyParseError on a wrong passphrase', () => {
    expect(() => fingerprintOfVaultKey(cryptoVectors.keys.encryptedEd25519Pem, 'wrong')).toThrow(KeyParseError);
  });
});

describe('SessionManager.importVaultKey (Paste VaultKey)', () => {
  const [vector] = cryptoVectors.vectors;
  const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;
  const goldenBase64 = decodeOpenSSHPem(goldenPem).b64;
  // A passphrase that passes the policy but does not open the golden key.
  const STRONG_BUT_WRONG = 'Correct1 horse! battery';

  /** No Vault yet; decryption is faked for the golden key unless `realCrypto`. */
  function importSetup(options: { realCrypto?: boolean } = {}) {
    const local = new MemoryStorageArea();
    const session = new MemoryStorageArea();
    const alarm: { at: number | null } = { at: null };
    const notifications: VaultState[] = [];
    const manager = new SessionManager({
      local,
      session,
      now: () => START,
      scheduleIdleCheck: async (at) => {
        alarm.at = at;
      },
      cancelIdleCheck: async () => {
        alarm.at = null;
      },
      notifyStateChanged: (state) => notifications.push(state),
      ...(options.realCrypto
        ? {}
        : {
            decryptFingerprint: (container: string, passphrase: string) => {
              if (container !== goldenBase64 || passphrase !== ENCRYPTED_FIXTURE_PASSPHRASE) {
                throw new KeyParseError('incorrect passphrase or corrupted key');
              }
              return vector!.sshFingerprint;
            },
          }),
    });
    return { manager, local, session, alarm, notifications };
  }

  it('stores the key as one line of Base64 and starts an unlocked session', async () => {
    const { manager, local, session, alarm, notifications } = importSetup();
    const result = await manager.importVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE);
    const unlocked = { status: 'unlocked', fingerprint: vector!.sshFingerprint, idleLockAt: START + IDLE_LOCK_MS };
    expect(result).toEqual({ ok: true, state: unlocked });
    expect(local.data.get(VAULT_KEY_STORAGE_KEY)).toEqual({
      version: 1,
      container: goldenBase64,
      fingerprint: vector!.sshFingerprint,
    });
    expect(JSON.stringify([...local.data])).not.toContain(ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(session.data.get(SESSION_STORAGE_KEY)).toMatchObject({ passphrase: ENCRYPTED_FIXTURE_PASSPHRASE });
    expect(alarm.at).toBe(START + IDLE_LOCK_MS);
    expect(notifications).toEqual([unlocked]);
  });

  it.each([
    ['a weak passphrase', goldenPem, 'Password1!', { code: 'weak-passphrase' }],
    ['a strong but wrong passphrase', goldenPem, STRONG_BUT_WRONG, { code: 'wrong-passphrase' }],
    ['blank key text', '  ', ENCRYPTED_FIXTURE_PASSPHRASE, { code: 'empty-key' }],
    ['an unencrypted key', cryptoVectors.keys.unencryptedEd25519Pem, ENCRYPTED_FIXTURE_PASSPHRASE, { code: 'invalid-key' }],
  ])('refuses %s and stores nothing', async (_name, keyText, passphrase, failure) => {
    const { manager, local, session, notifications } = importSetup();
    expect(await manager.importVaultKey(keyText, passphrase)).toEqual({
      ok: false,
      failure,
      state: { status: 'no-vault' },
    });
    expect(local.data.size).toBe(0);
    expect(session.data.size).toBe(0);
    expect(notifications).toEqual([]);
  });

  it('checks the passphrase policy before decrypting', async () => {
    let decrypted = false;
    const guarded = new SessionManager({
      local: new MemoryStorageArea(),
      session: new MemoryStorageArea(),
      now: () => START,
      scheduleIdleCheck: async () => {},
      cancelIdleCheck: async () => {},
      notifyStateChanged: () => {},
      decryptFingerprint: () => {
        decrypted = true;
        return vector!.sshFingerprint;
      },
    });
    expect((await guarded.importVaultKey(goldenPem, 'vaultkey1234!')).ok).toBe(false);
    expect(decrypted).toBe(false);
  });

  it('never replaces a usable Vault Key', async () => {
    const { manager, local } = importSetup();
    expect((await manager.importVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE)).ok).toBe(true);
    const stored = local.data.get(VAULT_KEY_STORAGE_KEY);
    const second = await manager.importVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(second).toMatchObject({ ok: false, failure: { code: 'vault-exists' } });
    expect(local.data.get(VAULT_KEY_STORAGE_KEY)).toEqual(stored);
  });

  it('replaces a stored record that does not parse, which already shows as no vault', async () => {
    const { manager, local } = importSetup();
    await local.set({ [VAULT_KEY_STORAGE_KEY]: { version: 99 } });
    expect(await manager.getState()).toEqual({ status: 'no-vault' });
    expect((await manager.importVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE)).ok).toBe(true);
    expect(local.data.get(VAULT_KEY_STORAGE_KEY)).toMatchObject({ container: goldenBase64 });
  });

  it('imports the Android golden key with real decryption, and the stored key unlocks again', async () => {
    const { manager } = importSetup({ realCrypto: true });
    expect((await manager.importVaultKey(goldenPem, ENCRYPTED_FIXTURE_PASSPHRASE)).ok).toBe(true);
    await manager.lock();
    expect(await manager.unlock(ENCRYPTED_FIXTURE_PASSPHRASE)).toMatchObject({
      ok: true,
      state: { status: 'unlocked', fingerprint: vector!.sshFingerprint },
    });
  });

  it('refuses a strong but wrong passphrase with real decryption', async () => {
    const { manager, local } = importSetup({ realCrypto: true });
    expect(await manager.importVaultKey(goldenPem, STRONG_BUT_WRONG)).toMatchObject({
      ok: false,
      failure: { code: 'wrong-passphrase' },
    });
    expect(local.data.size).toBe(0);
  });
});

describe('SessionManager.recoverVaultKey (Recover VaultKey)', () => {
  /** "abandon" ×23 + "art": valid words, as 1-based positions. */
  const COMBINATIONS = [...Array<number>(23).fill(1), 103];
  const STRONG = 'Correct1 horse! battery';
  const RECOVERED = { ok: true as const, container: 'RECOVERED', fingerprint: 'SHA256:recovered' };

  function recoverSetup(
    options: { withVault?: boolean; result?: RecoveryResult; onLookup?: () => Promise<void>; local?: MemoryStorageArea } = {},
  ) {
    const local = options.local ?? new MemoryStorageArea();
    const session = new MemoryStorageArea();
    const lookups: Array<[string, string]> = [];
    if (options.withVault) {
      void local.set({ [VAULT_KEY_STORAGE_KEY]: { version: 1, container: 'CONTAINER', fingerprint: FINGERPRINT } });
    }
    const manager = new SessionManager({
      local,
      session,
      now: () => START,
      scheduleIdleCheck: async () => {},
      cancelIdleCheck: async () => {},
      notifyStateChanged: () => {},
      recoverFromBackups: async (mnemonic, passphrase) => {
        lookups.push([mnemonic, passphrase]);
        await options.onLookup?.();
        return options.result ?? RECOVERED;
      },
    });
    return { manager, local, session, lookups };
  }

  it('looks up the words, stores the recovered key, marks quorum and unlocks', async () => {
    const { manager, local, session, lookups } = recoverSetup();
    const result = await manager.recoverVaultKey(COMBINATIONS, STRONG);
    expect(result).toEqual({ ok: true, state: { status: 'unlocked', fingerprint: 'SHA256:recovered', idleLockAt: START + IDLE_LOCK_MS } });
    expect(lookups).toEqual([[`${'abandon '.repeat(23)}art`, STRONG]]);
    expect(local.data.get(VAULT_KEY_STORAGE_KEY)).toEqual({ version: 1, container: 'RECOVERED', fingerprint: 'SHA256:recovered' });
    expect(local.data.get(VAULT_KEY_BACKUP_STATUS_KEY)).toMatchObject({ fingerprint: 'SHA256:recovered', quorumReached: true, lastRunAt: null });
    expect(session.data.get(SESSION_STORAGE_KEY)).toMatchObject({ passphrase: STRONG });
  });

  it.each([
    ['a value out of range', [...COMBINATIONS.slice(0, 23), 2049]],
    ['zero', [0, ...COMBINATIONS.slice(1)]],
    ['a failing checksum', Array<number>(24).fill(1)],
  ])('refuses %s before any lookup', async (_name, combinations) => {
    const { manager, lookups } = recoverSetup();
    expect(await manager.recoverVaultKey(combinations, STRONG)).toMatchObject({ ok: false, failure: { code: 'invalid-combinations' } });
    expect(lookups).toEqual([]);
  });

  it('refuses a weak passphrase before any lookup', async () => {
    const { manager, lookups } = recoverSetup();
    expect(await manager.recoverVaultKey(COMBINATIONS, 'Password1!')).toMatchObject({ ok: false, failure: { code: 'weak-passphrase' } });
    expect(lookups).toEqual([]);
  });

  it('refuses when a Vault Key is already stored, before any lookup', async () => {
    const { manager, lookups } = recoverSetup({ withVault: true });
    expect(await manager.recoverVaultKey(COMBINATIONS, STRONG)).toMatchObject({ ok: false, failure: { code: 'vault-exists' } });
    expect(lookups).toEqual([]);
  });

  it('passes a lookup failure through and stores nothing', async () => {
    const { manager, local } = recoverSetup({ result: { ok: false, failure: { code: 'sources-unreachable' } } });
    expect(await manager.recoverVaultKey(COMBINATIONS, STRONG)).toEqual({
      ok: false,
      failure: { code: 'sources-unreachable' },
      state: { status: 'no-vault' },
    });
    expect(local.data.size).toBe(0);
  });

  it('does not replace a Vault Key set up in another tab during the lookup', async () => {
    const local = new MemoryStorageArea();
    const { manager } = recoverSetup({
      local,
      onLookup: async () => {
        await local.set({ [VAULT_KEY_STORAGE_KEY]: { version: 1, container: 'OTHER', fingerprint: 'SHA256:other' } });
      },
    });
    expect(await manager.recoverVaultKey(COMBINATIONS, STRONG)).toMatchObject({ ok: false, failure: { code: 'vault-exists' } });
    expect(local.data.get(VAULT_KEY_STORAGE_KEY)).toMatchObject({ fingerprint: 'SHA256:other' });
  });

  it('answers state requests while a lookup is in progress', async () => {
    let release!: () => void;
    const { manager } = recoverSetup({ onLookup: () => new Promise<void>((resolve) => (release = resolve)) });
    const recovering = manager.recoverVaultKey(COMBINATIONS, STRONG);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await manager.getState()).toEqual({ status: 'no-vault' });
    release();
    expect((await recovering).ok).toBe(true);
  });
});
