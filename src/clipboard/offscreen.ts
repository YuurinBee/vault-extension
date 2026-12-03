/**
 * The offscreen document (`offscreen.html`): writes the clipboard for the
 * service worker, which has no DOM and so no clipboard of its own.
 *
 * Chrome's documented way: an offscreen document created with the CLIPBOARD
 * reason runs `document.execCommand('copy')`. The document cannot take focus,
 * so the async `navigator.clipboard` API would be refused here. The `copy`
 * event handler supplies the text directly, which also lets the clear step
 * write an empty string (a selection-based copy cannot copy nothing).
 *
 * This page also receives every message pages send to the worker; it answers
 * only its own and ignores the rest without responding.
 */
import { OFFSCREEN_CLIPBOARD_TARGET, type OffscreenClipboardMessage } from './messages.js';

function writeClipboard(text: string): boolean {
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', onCopy);
  try {
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const m = message as Partial<OffscreenClipboardMessage> | null;
  if (m?.target !== OFFSCREEN_CLIPBOARD_TARGET || typeof m.text !== 'string') return false;
  // Only this extension's worker writes here.
  if (sender.id !== chrome.runtime.id) return false;
  let ok = false;
  try {
    ok = writeClipboard(m.text);
  } catch {
    ok = false;
  }
  sendResponse({ ok });
  return false;
});
