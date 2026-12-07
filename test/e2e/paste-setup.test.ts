/**
 * Paste VaultKey through the real UI, in the built extension, on a fresh
 * profile with no Vault Key. Uses the Android golden test key, whose fixture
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

async function pasteKey(text: string): Promise<void> {
  await page.getByLabel('VaultKey', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Continue' }).click();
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
    await expect.poll(() => page.getByRole('heading', { name: 'Login with VaultKey' }).isVisible()).toBe(true);
  });

  it('refuses text that is not a supported key, before asking for a passphrase', async () => {
    await pasteKey(cryptoVectors.keys.unencryptedEd25519Pem);
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('not a supported encrypted Ed25519');
    expect(await page.getByLabel('VaultKey Passphrase').count()).toBe(0);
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
