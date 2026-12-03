/**
 * Service worker: owns the session and answers the UI pages.
 *
 * Chrome stops this worker after about 30 s without events and starts a fresh
 * copy on the next one, so it keeps no state in variables: everything lives in
 * `chrome.storage` (see `src/session/session.ts`). Listeners are registered
 * synchronously at the top level, as MV3 requires for events that wake the
 * worker.
 */
import { parseRequest, type Response, type StateChangedMessage, type VaultState } from '../messages.js';
import { CLIPBOARD_CLEAR_ALARM, clearPendingClipboardOnStartup, clearSensitiveClipboard, copySensitive } from '../clipboard/sensitive-clipboard.js';
import { KeyService } from '../keys/key-service.js';
import { SessionManager } from '../session/session.js';

const IDLE_ALARM = 'idle-lock';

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

chrome.runtime.onStartup.addListener(() => {
  void sessionManager.onBrowserStartup();
  // The OS clipboard outlives the browser; finish a clear the last session left pending.
  clearPendingClipboardOnStartup().catch(() => console.error('Clipboard clear failed'));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IDLE_ALARM) void sessionManager.onIdleAlarm();
  if (alarm.name === CLIPBOARD_CLEAR_ALARM) clearSensitiveClipboard().catch(() => console.error('Clipboard clear failed'));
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
      return sessionManager.importVaultKey(request.keyText, request.passphrase);
    case 'recover-vault-key':
      return sessionManager.recoverVaultKey(request.combinations, request.passphrase);
    case 'unlock':
      return sessionManager.unlock(request.passphrase);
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
      return result.ok ? { ok: true, state: result.state, key: result.value } : result;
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
