/**
 * Service worker: owns the session and answers the UI pages.
 *
 * Chrome stops this worker after about 30 s without events and starts a fresh
 * copy on the next one, so it keeps no state in variables: everything lives in
 * `chrome.storage` (see `src/session/session.ts`). Listeners are registered
 * synchronously at the top level, as MV3 requires for events that wake the
 * worker.
 */
import { parseRequest, type BackupChangedMessage, type Response, type StateChangedMessage, type VaultState } from '../messages.js';
import { BackupRunner, type UnlockReason } from '../backup/backup-runner.js';
import { CLIPBOARD_CLEAR_ALARM, clearPendingClipboardOnStartup, clearSensitiveClipboard, copySensitive } from '../clipboard/sensitive-clipboard.js';
import { KeyService } from '../keys/key-service.js';
import { SessionManager } from '../session/session.js';

const IDLE_ALARM = 'idle-lock';
/** Wakes the worker to resume or retry backup jobs (`src/backup/backup-runner.ts`). */
const BACKUP_ALARM = 'backup-run';

const sessionManager = new SessionManager({
  local: chrome.storage.local,
  session: chrome.storage.session,
  now: () => Date.now(),
  async scheduleIdleCheck(at) {
    // Creating an alarm with an existing name replaces it. Chrome may delay a
    // packed extension's alarm to 30 s from now at the earliest; the per-request
    // deadline check covers that gap.
    await chrome.alarms.create(IDLE_ALARM, { when: at });
  },
  async cancelIdleCheck() {
    await chrome.alarms.clear(IDLE_ALARM);
  },
  notifyStateChanged(state: VaultState) {
    const message: StateChangedMessage = { type: 'state-changed', state };
    // Rejects with "Receiving end does not exist" when no page is open; that is fine.
    chrome.runtime.sendMessage(message).catch(() => undefined);
  },
});

const keyService = new KeyService({
  local: chrome.storage.local,
  session: sessionManager,
  now: () => Date.now(),
  copySensitive: (text) => copySensitive(text),
});

const backupRunner = new BackupRunner({
  local: chrome.storage.local,
  session: chrome.storage.session,
  now: () => Date.now(),
  async secrets() {
    // Reads the session without recording activity: background work never
    // keeps the vault unlocked.
    const { value } = await sessionManager.whileUnlocked(async ({ passphrase, vaultKey }) => ({ passphrase, vaultKey }));
    return value;
  },
  async scheduleWake(at) {
    await chrome.alarms.create(BACKUP_ALARM, { when: at });
  },
  async cancelWake() {
    await chrome.alarms.clear(BACKUP_ALARM);
  },
  notify() {
    const message: BackupChangedMessage = { type: 'backup-changed' };
    chrome.runtime.sendMessage(message).catch(() => undefined);
  },
  keepAlive() {
    // Any extension API call resets the worker's idle timer.
    void chrome.runtime.getPlatformInfo();
  },
});

/** Queues the jobs that follow a new session; never fails the request that started it. */
function afterUnlock(response: Response, reason: UnlockReason): Response {
  if (response.ok) backupRunner.onUnlocked(reason).catch(() => console.error('Could not queue backups'));
  return response;
}

chrome.runtime.onStartup.addListener(() => {
  void sessionManager.onBrowserStartup();
  // The OS clipboard outlives the browser; finish a clear the last session left pending.
  clearPendingClipboardOnStartup().catch(() => console.error('Clipboard clear failed'));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IDLE_ALARM) void sessionManager.onIdleAlarm();
  if (alarm.name === CLIPBOARD_CLEAR_ALARM) clearSensitiveClipboard().catch(() => console.error('Clipboard clear failed'));
  if (alarm.name === BACKUP_ALARM) backupRunner.resume().catch(() => console.error('Backup resume failed'));
});

// The toolbar button opens the popup (`action.default_popup`), so no
// `action.onClicked` handler is needed.

/** Only this extension's own pages may talk to the worker. */
function isOwnPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

async function handle(message: unknown): Promise<Response> {
  const request = parseRequest(message);
  if (request === null) return { ok: false, error: 'bad-request' };
  switch (request.type) {
    case 'get-state':
      return { ok: true, state: await sessionManager.getState() };
    case 'import-vault-key':
      return afterUnlock(await sessionManager.importVaultKey(request.keyText, request.passphrase), 'import');
    case 'recover-vault-key':
      return afterUnlock(await sessionManager.recoverVaultKey(request.combinations, request.passphrase), 'recover');
    case 'unlock':
      return afterUnlock(await sessionManager.unlock(request.passphrase), 'unlock');
    case 'lock':
      return { ok: true, state: await sessionManager.lock() };
    case 'activity':
      return { ok: true, state: await sessionManager.recordActivity() };
    case 'list-keys': {
      const result = await keyService.listKeys();
      return result.ok ? { ok: true, state: result.state, keyList: result.value } : result;
    }
    case 'create-key': {
      const result = await keyService.createKey(request.keyName, request.passphrase);
      if (!result.ok) return result;
      // Android's `SetupService.addKey` → `scheduleKeyConsolidation`.
      backupRunner.enqueue([{ kind: 'key', createdAt: result.value.createdAt }]).catch(() => console.error('Could not queue backups'));
      return { ok: true, state: result.state, key: result.value };
    }
    case 'export-key': {
      const result = await keyService.exportKey(request.createdAt, request.passphrase, request.destination);
      return result.ok ? { ok: true, state: result.state, ...result.value } : result;
    }
    case 'copy-key-for-local-backup': {
      const result = await keyService.copyForLocalBackup(request.createdAt);
      return result.ok ? { ok: true, state: result.state, ...result.value } : result;
    }
    case 'confirm-local-backup': {
      const result = await keyService.confirmLocalBackup(request.createdAt, request.keyText);
      return result.ok ? { ok: true, state: result.state } : result;
    }
    case 'get-backup-status': {
      const { state, value } = await sessionManager.whileUnlocked(async ({ vaultKey }) => vaultKey);
      if (value === null) return { ok: false, failure: { code: 'locked' }, state };
      return { ok: true, state, backup: await backupRunner.overview(value) };
    }
    case 'run-backup': {
      const state = await sessionManager.getState();
      if (state.status !== 'unlocked') return { ok: false, failure: { code: 'locked' }, state };
      // The user asked, so freshness does not apply (Android's manual triggers).
      await backupRunner.enqueue(
        request.scope === 'all'
          ? [
              { kind: 'vault-key', force: true },
              { kind: 'keys', force: true },
            ]
          : [{ kind: 'key', createdAt: request.createdAt }],
      );
      return { ok: true, state };
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // The extension has no content scripts and no `externally_connectable`, so
  // only its own pages can send here; check anyway as defense in depth.
  if (!isOwnPage(sender)) return false;
  handle(message).then(sendResponse, (error: unknown) => {
    // Log the error type only: messages from crypto code could, in principle,
    // echo input, and the passphrase is in this request.
    console.error('Request failed:', error instanceof Error ? error.name : typeof error);
    sendResponse({ ok: false, error: 'internal' } satisfies Response);
  });
  return true; // keeps the channel open for the async sendResponse
});
