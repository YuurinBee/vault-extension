/**
 * Associated keys through the real UI, in the built extension: the empty list,
 * the backup-quorum gate on Create New Key, creating a key, and its details.
 *
 * The Vault Key is the Android golden test key, set up with Paste VaultKey.
 * Quorum is written straight into storage, in the shape Recover VaultKey
 * saves, because backup runs are not wired into the worker yet.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { readKeyPublicInfo } from '../../src/keys/public-info.js';
import { ASSOCIATED_KEY_PREFIX, type AssociatedKeyRecord } from '../../src/storage/associated-keys.js';
import { VAULT_KEY_BACKUP_STATUS_KEY } from '../../src/storage/vault-key-backup-status.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const extensionDir = resolve(import.meta.dirname, '../../dist/extension');
const [vector] = cryptoVectors.vectors;

let profileDir: string;
let context: BrowserContext;
let page: Page;

async function serviceWorker(): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

async function storedKeys(): Promise<AssociatedKeyRecord[]> {
  const local = await (await serviceWorker()).evaluate(() => chrome.storage.local.get(null));
  return Object.entries(local)
    .filter(([key]) => key.startsWith(ASSOCIATED_KEY_PREFIX))
    .map(([, value]) => value as AssociatedKeyRecord);
}

beforeAll(async () => {
  profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  // Chromium's headless clipboard needs the permission to read back what was copied.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  page = await context.newPage();
  await page.goto(new URL('app.html', (await serviceWorker()).url()).toString());

  await page.getByRole('button', { name: 'Paste VaultKey' }).click();
  await page.getByLabel('Vault Key', { exact: true }).fill(cryptoVectors.keys.encryptedEd25519Pem);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Vault Key passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
  await page.getByRole('button', { name: 'Log in' }).click();
  // expect.poll only works inside tests; bcrypt can take a few seconds here.
  await page.getByRole('heading', { name: 'Keys' }).waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await context?.close();
  await rm(profileDir, { recursive: true, force: true });
});

describe('associated keys', () => {
  it('lists no keys and keeps Create New Key off until the Vault Key backup has quorum', async () => {
    await expect.poll(() => page.getByText('No keys yet').isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Create New Key' }).isDisabled()).toBe(true);
    expect(await page.getByText('Your Vault Key is not backed up yet.').isVisible()).toBe(true);
  });

  it('allows Create New Key once quorum is saved', async () => {
    await (await serviceWorker()).evaluate(
      ([key, fingerprint]) =>
        chrome.storage.local.set({ [key!]: { version: 1, fingerprint, quorumReached: true, lastRunAt: null, sources: {} } }),
      [VAULT_KEY_BACKUP_STATUS_KEY, vector!.sshFingerprint],
    );
    await page.reload();
    await expect.poll(() => page.getByRole('button', { name: 'Create New Key' }).isEnabled()).toBe(true);
  });

  it('refuses a name containing "vault" and a wrong passphrase, storing nothing', async () => {
    await page.getByRole('button', { name: 'Create New Key' }).click();
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByLabel('Key Name').fill('My Vault key');
    await page.getByRole('button', { name: 'Create Key' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('cannot contain "vault"');
    expect(await page.getByLabel('VaultKey Passphrase').inputValue()).toBe('');

    await page.getByLabel('VaultKey Passphrase').fill('not the passphrase');
    await page.getByLabel('Key Name').fill('Work laptop');
    await page.getByRole('button', { name: 'Create Key' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('does not open this Vault Key');
    expect(await storedKeys()).toEqual([]);
  });

  it('creates a key that opens with the Vault Key passphrase, and shows its details', async () => {
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Create Key' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Key Details' }).isVisible()).toBe(true);

    const [stored] = await storedKeys();
    expect(stored).toMatchObject({ version: 1, keyName: 'Work laptop' });
    const parsed = parseVaultKey(stored!.container, ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(parsed.comment).toBe(String(stored!.createdAt));
    expect(parsed.rounds).toBe(128);

    const info = readKeyPublicInfo(stored!.container)!;
    expect(await page.getByText(info.publicKey).isVisible()).toBe(true);
    expect(await page.getByText(info.fingerprint).isVisible()).toBe(true);
    expect(await page.getByText('KDF rounds: 128').isVisible()).toBe(true);

    await page.getByRole('button', { name: 'Copy SSH public key' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(info.publicKey);
  });

  it('lists the new key and keeps it after locking and unlocking', async () => {
    await page.getByRole('button', { name: 'Back' }).click();
    await expect.poll(() => page.getByRole('button', { name: /^Work laptop,/ }).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByLabel('Vault Key passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect.poll(() => page.getByRole('button', { name: /^Work laptop,/ }).isVisible()).toBe(true);
  });
});
