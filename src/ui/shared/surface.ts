/**
 * Where the app is showing, and moving it between Chrome's side panel and a
 * full browser tab.
 *
 * The same app bundle (`app.js`) runs in both: `app.html` is the tab and
 * `sidepanel.html` (the manifest's `side_panel.default_path`) is the panel.
 * The panel page marks its `<body>` with the `panel` class, which is how the
 * code and the stylesheet tell the two apart.
 *
 * None of this needs the `tabs` permission: `chrome.tabs.create`,
 * `chrome.tabs.getCurrent`, `chrome.tabs.update` without a URL and
 * `chrome.tabs.remove` work without it, and `chrome.runtime.getContexts` lists
 * only this extension's own pages.
 */

/** True when this page is the side panel rather than a tab or the popup. */
export function isSidePanel(): boolean {
  return document.body.classList.contains('panel');
}

const APP_PAGE = 'app.html';

/**
 * Shows the app in a tab: brings an app tab that is already open to the front,
 * or opens a new one. Reusing the tab avoids a pile of identical Vault tabs.
 */
export async function openAppTab(): Promise<void> {
  const url = chrome.runtime.getURL(APP_PAGE);
  const [existing] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [url] });
  if (existing && existing.tabId >= 0) {
    await chrome.tabs.update(existing.tabId, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
}

/**
 * Opens the side panel in the given window. Chrome accepts
 * `chrome.sidePanel.open` only while handling a user gesture, so call this
 * straight from a click handler with a window ID looked up beforehand: an
 * `await` before it can use the gesture up.
 */
export function openSidePanel(windowId: number): Promise<void> {
  return chrome.sidePanel.open({ windowId });
}

/**
 * The ID of the window this page is in, looked up ahead of time so a click can
 * open the side panel at once (see `openSidePanel`). Works in tabs and the
 * popup; `null` if it cannot be found.
 */
export async function currentWindowId(): Promise<number | null> {
  const tab = await chrome.tabs.getCurrent();
  if (tab) return tab.windowId;
  // The popup is not a tab; it belongs to the window whose toolbar opened it.
  const window = await chrome.windows.getCurrent().catch(() => null);
  return window?.id ?? null;
}
