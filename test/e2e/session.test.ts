/**
 * M1 gate: the extension locks and unlocks correctly across service-worker
 * restarts and browser restarts.
 *
 * Loads the built extension (`dist/extension`) into Playwright's Chromium with
 * a temporary profile. There is no setup UI before M2, so the golden Android
 * test key is written into `chrome.storage.local` directly, the way M2's setup
 * flows will store it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extensionArgs } from './offline-args.js';
import type { Request, Response, VaultState } from '../../src/messages.js';
import { IDLE_LOCK_MS, SESSION_STORAGE_KEY } from '../../src/session/session.js';
import { VAULT_KEY_STORAGE_KEY, type VaultKeyRecord } from '../../src/storage/vault-key-record.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const extensionDir = resolve(import.meta.dirname, '../../dist/extension');
const [vector] = cryptoVectors.vectors;
const record: VaultKeyRecord = {
  version: 1,
  container: cryptoVectors.keys.encryptedEd25519Pem,
  fingerprint: vector!.sshFingerprint,
};

let profileDir: string;
let context: BrowserContext;

async function launch(): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profileDir, {
    // The full Chromium build in new headless mode; the headless shell cannot
    // load extensions.
    channel: 'chromium',
    headless: true,
    args: extensionArgs(extensionDir),
  });
}

async function serviceWorker(): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

async function extensionUrl(path: string): Promise<string> {
  return new URL(path, (await serviceWorker()).url()).toString();
}

async function openApp(): Promise<Page> {
  const page = await context.newPage();
  await page.goto(await extensionUrl('app.html'));
  return page;
}

/** Sends a request from an extension page, exactly as the UI does. */
function request(page: Page, message: Request): Promise<Response> {
  return page.evaluate((m) => chrome.runtime.sendMessage(m), message) as Promise<Response>;
}

async function state(page: Page): Promise<VaultState> {
  const response = await request(page, { type: 'get-state' });
  if (!response.ok) throw new Error(`get-state failed: ${JSON.stringify(response)}`);
  return response.state;
}

async function unlockThroughUi(page: Page, passphrase: string): Promise<void> {
  await page.getByLabel('VaultKey Passphrase').fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

/** Stops every service worker the way Chrome does when one is idle. */
async function stopServiceWorker(page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await cdp.detach();
}

beforeAll(async () => {
  profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  context = await launch();
  await (await serviceWorker()).evaluate(
    ([key, value]) => chrome.storage.local.set({ [key]: value }),
    [VAULT_KEY_STORAGE_KEY, record] as const,
  );
});

afterAll(async () => {
  await context?.close();
  await rm(profileDir, { recursive: true, force: true });
});

describe('session across restarts (M1 gate)', () => {
  it('starts locked and shows the stored Vault Key', async () => {
    const page = await openApp();
    await expect.poll(() => page.getByRole('heading', { name: 'VaultKey Passphrase' }).isVisible()).toBe(true);
    await expect.poll(() => page.locator('code').textContent()).toBe(record.fingerprint);
    expect(await state(page)).toEqual({ status: 'locked', fingerprint: record.fingerprint });
    await page.close();
  });

  it('refuses a wrong passphrase in the UI and clears the field', async () => {
    const page = await openApp();
    await unlockThroughUi(page, 'not the passphrase');
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('does not open this Vault Key');
    expect(await page.getByLabel('VaultKey Passphrase').inputValue()).toBe('');
    expect((await state(page)).status).toBe('locked');
    await page.close();
  });

  it('unlocks through the UI, keeping the passphrase only in session storage', async () => {
    const page = await openApp();
    await unlockThroughUi(page, ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => page.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);

    const worker = await serviceWorker();
    const stored = await worker.evaluate(async () => ({
      local: JSON.stringify(await chrome.storage.local.get(null)),
      session: await chrome.storage.session.get(null),
      alarm: await chrome.alarms.get('idle-lock'),
    }));
    expect(stored.local).not.toContain(ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(stored.session[SESSION_STORAGE_KEY]).toMatchObject({ passphrase: ENCRYPTED_FIXTURE_PASSPHRASE });
    const unlocked = await state(page);
    expect(unlocked.status).toBe('unlocked');
    // The alarm is armed for the idle deadline.
    expect(stored.alarm?.scheduledTime).toBeGreaterThan(Date.now() + IDLE_LOCK_MS - 60_000);
    await page.close();
  });

  it('stays unlocked when Chrome stops and restarts the service worker', async () => {
    const page = await openApp();
    const before = await serviceWorker();
    const marker = await before.evaluate(() => ((globalThis as { marker?: string }).marker = crypto.randomUUID()));
    await stopServiceWorker(page);
    // The next message wakes a fresh worker; the old instance's globals are gone.
    expect((await state(page)).status).toBe('unlocked');
    const after = await serviceWorker();
    expect(await after.evaluate(() => (globalThis as { marker?: string }).marker)).not.toBe(marker);
    await page.close();
  });

  it('locks from the popup, and the open app tab follows', async () => {
    const app = await openApp();
    await expect.poll(() => app.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    const popup = await context.newPage();
    await popup.goto(await extensionUrl('popup.html'));
    await expect.poll(() => popup.locator('.chip').textContent()).toBe('Unlocked');
    await popup.getByRole('button', { name: 'Lock' }).click();
    await expect.poll(() => popup.locator('.chip').textContent()).toBe('Locked');
    // The worker's state-changed broadcast updates the other page without a reload.
    await expect.poll(() => app.getByRole('heading', { name: 'VaultKey Passphrase' }).isVisible()).toBe(true);
    expect(await (await serviceWorker()).evaluate(() => chrome.storage.session.get(null))).toEqual({});
    await popup.close();
    await app.close();
  });

  it('runs the app in the side panel page too, sharing the session with the tab', async () => {
    // Playwright cannot drive Chrome's real side panel, so the panel's page is
    // loaded in a tab: it is the same document Chrome shows in the panel.
    const app = await openApp();
    await expect.poll(() => app.getByRole('heading', { name: 'VaultKey Passphrase' }).isVisible()).toBe(true);
    await expect.poll(() => app.getByRole('button', { name: 'Open in Side Panel' }).isVisible()).toBe(true);
    const panel = await context.newPage();
    await panel.goto(await extensionUrl('sidepanel.html'));
    await unlockThroughUi(panel, ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => panel.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    // Unlocking in the panel unlocks the open tab as well.
    await expect.poll(() => app.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    // "Open in Tab" brings the app tab that is already open forward instead
    // of opening another, then closes the panel's page.
    const pagesBefore = context.pages().length;
    await panel.getByRole('button', { name: 'Open in Tab' }).click();
    await expect.poll(() => panel.isClosed()).toBe(true);
    expect(context.pages().length).toBe(pagesBefore - 1);
    // Leave it locked, as the tests below expect.
    expect((await request(app, { type: 'lock' })).ok).toBe(true);
    await app.close();
  });

  it('locks once 5 minutes pass without use, even after a worker restart', async () => {
    const page = await openApp();
    await unlockThroughUi(page, ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => page.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    // Waiting 5 real minutes is too slow for a test, so move the last activity back.
    await (await serviceWorker()).evaluate(async (key) => {
      const { [key]: session } = await chrome.storage.session.get(key);
      await chrome.storage.session.set({ [key]: { ...(session as object), lastActivityAt: Date.now() - 5 * 60_000 - 1 } });
    }, SESSION_STORAGE_KEY);
    await stopServiceWorker(page);
    expect(await state(page)).toEqual({ status: 'locked', fingerprint: record.fingerprint });
    expect(await (await serviceWorker()).evaluate(() => chrome.storage.session.get(null))).toEqual({});
    await page.close();
  });

  it('is locked after a browser restart, with the Vault Key still stored', async () => {
    const page = await openApp();
    await unlockThroughUi(page, ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => page.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);

    await context.close();
    context = await launch();
    const reopened = await openApp();
    expect(await state(reopened)).toEqual({ status: 'locked', fingerprint: record.fingerprint });
    expect(await (await serviceWorker()).evaluate(() => chrome.storage.session.get(null))).toEqual({});

    // And it unlocks again normally.
    await unlockThroughUi(reopened, ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => reopened.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    await reopened.close();
  });
});
