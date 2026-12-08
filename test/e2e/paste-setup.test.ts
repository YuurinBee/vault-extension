/**
 * Login with VaultKey (paste) through the real UI, in the built extension, on
 * a fresh profile with no Vault Key. Uses the Android golden test key, whose fixture
 * passphrase passes the strength policy.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decodeOpenSSHPem } from 'meltify-ts';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extensionArgs } from './offline-args.js';
import { SESSION_STORAGE_KEY } from '../../src/session/session.js';
import { VAULT_KEY_STORAGE_KEY } from '../../src/storage/vault-key-record.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const extensionDir = resolve(import.meta.dirname, '../../dist/extension');
const [vector] = cryptoVectors.vectors;
const goldenPem = cryptoVectors.keys.encryptedEd25519Pem;

let profileDir: string;
let context: BrowserContext;
let page: Page;

async function serviceWorker(): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

async function storage(): Promise<{ local: Record<string, unknown>; session: Record<string, unknown> }> {
  return (await serviceWorker()).evaluate(async () => ({
    local: await chrome.storage.local.get(null),
    session: await chrome.storage.session.get(null),
  }));
}

/**
 * Pastes as a keyboard user does: copy, then Ctrl+V on the screen. The Paste
 * VaultKey button needs Chrome to allow reading the clipboard, which a headless
 * browser refuses (Playwright cannot grant it to an extension), so the button
 * gets its own test of that refusal below.
 */
async function pasteKey(text: string): Promise<void> {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press('Control+V');
}

async function submitPassphrase(passphrase: string): Promise<void> {
  await page.getByLabel('VaultKey Passphrase').fill(passphrase);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
}

beforeAll(async () => {
  profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: extensionArgs(extensionDir),
  });
  page = await context.newPage();
  await page.goto(new URL('app.html', (await serviceWorker()).url()).toString());
});

afterAll(async () => {
  await context?.close();
  await rm(profileDir, { recursive: true, force: true });
});

describe('Paste VaultKey', () => {
  it('shows setup on a browser with no Vault Key', async () => {
    await expect.poll(() => page.getByRole('heading', { name: 'Vault by ZenTen' }).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Login with VaultKey' }).click();
    // Laid out as on Android: no text box, the step line, and Paste VaultKey.
    await expect.poll(() => page.getByRole('heading', { name: 'VaultKey', exact: true }).isVisible()).toBe(true);
    expect(await page.getByText('Step 1 of 2').isVisible()).toBe(true);
    expect(await page.getByRole('textbox').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Paste VaultKey' }).isVisible()).toBe(true);
  });

  it('says to press Ctrl+V when Chrome will not let the button read the clipboard', async () => {
    await page.getByRole('button', { name: 'Paste VaultKey' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('could not read the clipboard');
    // The shortcut named depends on the computer: Ctrl+V, or ⌘V on a Mac.
    expect(await page.getByRole('alert').textContent()).toMatch(/Ctrl\+V|⌘V/);
  });

  it('refuses text that is not a supported key, before asking for a passphrase', async () => {
    await pasteKey(cryptoVectors.keys.unencryptedEd25519Pem);
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('not a supported encrypted Ed25519');
    expect(await page.getByLabel('VaultKey Passphrase').count()).toBe(0);
  });

  it('clears the clipboard after a paste, even a refused one', async () => {
    // Pasting again now finds nothing, so the clear worked.
    await page.keyboard.press('Control+V');
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('The clipboard is empty');
  });

  it('refuses a passphrase below the strength floor and keeps it for the preview', async () => {
    await pasteKey(goldenPem);
    await submitPassphrase('Password1!');
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('length and strength rules');
    expect(await page.getByLabel('VaultKey Passphrase').inputValue()).toBe('Password1!');
    expect((await storage()).local).toEqual({});
  });

  it('refuses a strong passphrase that does not open the key, and clears it', async () => {
    await submitPassphrase('Correct1 horse! battery');
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('does not open this Vault Key');
    expect(await page.getByLabel('VaultKey Passphrase').inputValue()).toBe('');
    expect((await storage()).local).toEqual({});
  });

  it('opens the Vault with the right passphrase, storing only the encrypted key', async () => {
    await submitPassphrase(ENCRYPTED_FIXTURE_PASSPHRASE);
    await expect.poll(() => page.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
    const stored = await storage();
    expect(stored.local[VAULT_KEY_STORAGE_KEY]).toEqual({
      version: 1,
      container: decodeOpenSSHPem(goldenPem).b64,
      fingerprint: vector!.sshFingerprint,
    });
    expect(JSON.stringify(stored.local)).not.toContain(ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(stored.session[SESSION_STORAGE_KEY]).toMatchObject({ passphrase: ENCRYPTED_FIXTURE_PASSPHRASE });
  });

  it('then locks and unlocks like any stored Vault Key', async () => {
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Keys' }).isVisible()).toBe(true);
  });
});
