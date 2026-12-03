/** Messages from the service worker to the offscreen clipboard document. */
export const OFFSCREEN_CLIPBOARD_TARGET = 'offscreen-clipboard';

export interface OffscreenClipboardMessage {
  target: typeof OFFSCREEN_CLIPBOARD_TARGET;
  /** The text to place on the clipboard; empty to clear it. */
  text: string;
}
