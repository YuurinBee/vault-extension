/**
 * Sensitive clipboard writes from the service worker, cleared after 60 s.
 *
 * Follows Android's `SensitiveClipboard` (`ui/components/` in `vault-kotlin`)
 * as far as a browser allows:
 * - The text is an encrypted key export, never a plaintext key.
 * - The clear is a `chrome.alarms` alarm, which fires even when every
 *   extension page is closed and the worker was stopped; a newer copy replaces
 *   the pending clear, as Android's unique WorkManager job does.
 * - Unlike Android, the clear is unconditional: checking whether the clipboard
 *   still holds the export would need the `clipboardRead` permission, which
 *   shows users a "read data you copy and paste" warning. Android clears
 *   unconditionally too whenever it runs in the background, which is the usual
 *   case. So text copied after an export, within its 60 s, is also cleared.
 * - Browsers have no "sensitive clip" flag like Android 13's.
 * - Chrome may run an alarm up to 30 s late, so the clear lands 60–90 s after
 *   the copy. A clear still pending when the browser starts runs at once,
 *   because the OS clipboard outlives the browser.
 */
import { OFFSCREEN_CLIPBOARD_TARGET, type OffscreenClipboardMessage } from './messages.js';

/** Android's `CLEAR_DELAY_SECONDS`. */
export const CLIPBOARD_CLEAR_DELAY_MS = 60_000;
export const CLIPBOARD_CLEAR_ALARM = 'clipboard-clear';
const OFFSCREEN_URL = 'offscreen.html';

/** Thrown when the clipboard write was refused. */
export class ClipboardWriteError extends Error {
  constructor() {
    super('The clipboard write was refused');
    this.name = 'ClipboardWriteError';
  }
}

// Two requests at once must not both try to create the one allowed document.
let creating: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: 'Copy an encrypted key export to the clipboard and clear it after 60 seconds.',
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function writeClipboard(text: string): Promise<void> {
  await ensureOffscreenDocument();
  const message: OffscreenClipboardMessage = { target: OFFSCREEN_CLIPBOARD_TARGET, text };
  const response = (await chrome.runtime.sendMessage(message)) as { ok?: boolean } | undefined;
  if (response?.ok !== true) throw new ClipboardWriteError();
}

/** Copies `text` and schedules the clear. Returns when the clear is due (ms since the epoch). */
export async function copySensitive(text: string, now: number = Date.now()): Promise<number> {
  await writeClipboard(text);
  const clearsAt = now + CLIPBOARD_CLEAR_DELAY_MS;
  // Same name: replaces any earlier pending clear.
  await chrome.alarms.create(CLIPBOARD_CLEAR_ALARM, { when: clearsAt });
  return clearsAt;
}

/** The clear alarm fired: empty the clipboard and close the offscreen document. */
export async function clearSensitiveClipboard(): Promise<void> {
  await chrome.alarms.clear(CLIPBOARD_CLEAR_ALARM);
  try {
    await writeClipboard('');
  } finally {
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  }
}

/** Browser start: run a clear the last session left pending. */
export async function clearPendingClipboardOnStartup(): Promise<void> {
  if (await chrome.alarms.get(CLIPBOARD_CLEAR_ALARM)) await clearSensitiveClipboard();
}
