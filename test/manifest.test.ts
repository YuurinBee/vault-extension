/**
 * Manifest checks that guard security properties.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TIME_SOURCES } from '../src/backup/remote-readiness.js';
import { DEFAULT_BRAVE_ENDPOINTS } from '../src/brave/list-passwords.js';

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '../extension/manifest.json'), 'utf8')) as {
  host_permissions?: string[];
  permissions?: string[];
  side_panel?: { default_path?: string };
};

describe('manifest', () => {
  it('grants host permission for every clock-check time source', () => {
    // Without it the worker cannot read the Date header, every source "fails",
    // and the check reports `time-unverifiable`, which lets backups through
    // with the clock unchecked. So a missing permission must fail here.
    expect(manifest.host_permissions).toEqual(expect.arrayContaining([...TIME_SOURCES]));
  });

  it('grants host permission for every default Brave Sync endpoint', () => {
    // The worker's fetch to litesync works only with it, since the servers
    // send no CORS headers; without it every Brave source would fail.
    for (const endpoint of DEFAULT_BRAVE_ENDPOINTS) {
      expect(manifest.host_permissions).toContain(`${endpoint}/*`);
    }
  });

  it('asks for named hosts only, never all URLs or a wildcard host or scheme', () => {
    for (const pattern of manifest.host_permissions ?? []) {
      expect(pattern).toMatch(/^https:\/\/[a-z0-9.-]+\//);
    }
  });

  it('asks for exactly the API permissions in use', () => {
    // `offscreen` and `clipboardWrite` are for the 60 s clipboard export,
    // `sidePanel` for showing the app in Chrome's side panel. Never
    // `clipboardRead` (users are warned it reads everything they copy), `tabs`
    // or `<all_urls>`: the plan's permission list.
    expect([...(manifest.permissions ?? [])].sort()).toEqual(['alarms', 'clipboardWrite', 'offscreen', 'sidePanel', 'storage']);
  });

  it('shows the app in the side panel from a page that exists', () => {
    // The side panel is the same app as the tab; a wrong path would show an
    // error page in the panel.
    const path = manifest.side_panel?.default_path;
    expect(path).toBe('sidepanel.html');
    expect(existsSync(resolve(import.meta.dirname, '../extension', path!))).toBe(true);
  });
});
