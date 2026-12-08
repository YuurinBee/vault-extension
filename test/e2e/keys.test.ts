/**
 * Associated keys through the real UI, in the built extension: the empty list,
 * the backup-quorum gate on Create New Key, creating a key, its mandatory
 * local backup, its details and backup status, and clipboard and QR export.
 *
 * The Vault Key is the Android golden test key, set up with Login with VaultKey (paste).
 * The browser resolves no host names (`offline-args.ts`), so the real backup
 * runs that setup starts fail at every source: the Vault Key never reaches
 * quorum here. Quorum is then written straight into storage, in the shape
 * Recover VaultKey saves, to reach Create New Key.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extensionArgs } from './offline-args.js';
import { parseVaultKey } from '../../src/crypto/ssh-key.js';
import { readKeyPublicInfo } from '../../src/keys/public-info.js';
import { ASSOCIATED_KEY_PREFIX, PENDING_LOCAL_BACKUP_KEY, type AssociatedKeyRecord } from '../../src/storage/associated-keys.js';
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

async function localItem(key: string): Promise<unknown> {
  return (await (await serviceWorker()).evaluate((k) => chrome.storage.local.get(k), key))[key];
}

function readClipboard(): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

beforeAll(async () => {
  profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: extensionArgs(extensionDir),
  });
  // Chromium's headless clipboard needs the permission to read back what was copied.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  page = await context.newPage();
  await page.goto(new URL('app.html', (await serviceWorker()).url()).toString());

  await page.getByRole('button', { name: 'Login with VaultKey' }).click();
  // Copy, then Ctrl+V: the Paste VaultKey button needs a clipboard permission a headless browser refuses.
  await page.evaluate((value) => navigator.clipboard.writeText(value), cryptoVectors.keys.encryptedEd25519Pem);
  await page.keyboard.press('Control+V');
  await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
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

  it('runs the Vault Key backup after setup, and shows each unreachable source as failed', async () => {
    // The run setup started: every source fails to connect, so no quorum.
    await expect
      .poll(async () => Object.keys(((await localItem(VAULT_KEY_BACKUP_STATUS_KEY)) as { sources?: object } | undefined)?.sources ?? {}).length)
      .toBe(4);
    expect(await localItem(VAULT_KEY_BACKUP_STATUS_KEY)).toMatchObject({ quorumReached: false, lastRunAt: expect.any(Number) });
    // It is retried with backoff, as Android's setup keeps retrying.
    await expect.poll(async () => (await (await serviceWorker()).evaluate(() => chrome.alarms.get('backup-run')))?.scheduledTime ?? 0).toBeGreaterThan(Date.now());

    await page.getByRole('button', { name: 'Backups', exact: true }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Backups' }).isVisible()).toBe(true);
    await expect.poll(() => page.getByText('Failed: could not check').count()).toBe(4);
    expect(await page.getByText(/^Not backed up yet: it needs a copy on at least one relay/).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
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

  it('creates a key that opens with the Vault Key passphrase, then requires its local backup', async () => {
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Create Key' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Export Key' }).isVisible()).toBe(true);

    const [stored] = await storedKeys();
    expect(stored).toMatchObject({ version: 1, keyName: 'Work laptop' });
    const parsed = parseVaultKey(stored!.container, ENCRYPTED_FIXTURE_PASSPHRASE);
    expect(parsed.comment).toBe(String(stored!.createdAt));
    expect(parsed.rounds).toBe(128);
    expect(await localItem(PENDING_LOCAL_BACKUP_KEY)).toEqual([stored!.createdAt]);
  });

  it('keeps requiring the backup after a reload', async () => {
    await page.reload();
    await expect.poll(() => page.getByRole('heading', { name: 'Export Key' }).isVisible()).toBe(true);
  });

  it("copies the key's export from the worker, then confirms only the same key pasted back", async () => {
    const [stored] = await storedKeys();
    await page.getByRole('button', { name: 'Copy Key' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Confirm Backup' }).isVisible()).toBe(true);
    const exported = await readClipboard();
    expect(exported.split('\n').slice(0, 5)).toEqual([
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      stored!.container,
      '-----END OPENSSH PRIVATE KEY-----',
      `unixTimestamp:${stored!.createdAt}`,
      'label:Work laptop',
    ]);

    await page.getByLabel('Saved key').fill(cryptoVectors.keys.encryptedEd25519Pem);
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('does not match this entry');

    await page.getByLabel('Saved key').fill(exported);
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Key Details' }).isVisible()).toBe(true);
    expect(await localItem(PENDING_LOCAL_BACKUP_KEY)).toBeUndefined();
  });

  it("shows the key's backup at each source, tried once it was created", async () => {
    // The targeted job queued by Create New Key could not reach any source.
    await expect.poll(() => page.getByText('Could not check (could not connect)').count()).toBe(4);
    // Each source row says when a copy was last confirmed.
    expect(await page.getByText('Last confirmed: never').count()).toBe(4);
    await page.getByRole('button', { name: 'Consolidate Backup' }).click();
    // Queued again, and it fails the same way; the page follows the worker.
    await expect.poll(() => page.getByRole('button', { name: 'Consolidate Backup' }).isEnabled()).toBe(true);
    expect(await page.getByRole('alert').count()).toBe(0);
  });

  it('shows the public key and fingerprint, and copies the public key', async () => {
    const [stored] = await storedKeys();
    const info = readKeyPublicInfo(stored!.container)!;
    expect(await page.getByText(info.publicKey).isVisible()).toBe(true);
    expect(await page.getByText(info.fingerprint).isVisible()).toBe(true);
    expect(await page.getByText('KDF rounds: 128').isVisible()).toBe(true);

    await page.getByRole('button', { name: 'Copy SSH public key' }).click();
    await expect.poll(() => readClipboard()).toBe(info.publicKey);
  });

  it('exports to the clipboard only with the right passphrase, and clears it when the alarm fires', async () => {
    const [stored] = await storedKeys();
    await page.getByRole('button', { name: 'Export Key to Clipboard' }).click();
    await page.getByLabel('VaultKey Passphrase').fill('not the passphrase');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('does not match this key');
    expect(await readClipboard()).not.toContain('OPENSSH');

    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(() => page.getByRole('status').textContent()).toContain('cleared in 60 seconds');
    expect(await readClipboard()).toContain(`unixTimestamp:${stored!.createdAt}`);

    const worker = await serviceWorker();
    const alarm = await worker.evaluate(() => chrome.alarms.get('clipboard-clear'));
    expect(alarm!.scheduledTime).toBeGreaterThan(Date.now() + 50_000);
    // Bring the clear forward instead of waiting a minute (unpacked extensions may set short alarms).
    await worker.evaluate(() => chrome.alarms.create('clipboard-clear', { when: Date.now() + 200 }));
    await expect.poll(() => readClipboard()).toBe('');
    await expect.poll(() => worker.evaluate(() => chrome.offscreen.hasDocument())).toBe(false);
  });

  it('shows the export as a QR code after the passphrase, and drops it on Close', async () => {
    await page.getByRole('button', { name: 'Show Key as QR Code' }).click();
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(() => page.getByRole('img', { name: /QR code of the encrypted key/ }).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Close' }).click();
    expect(await page.getByRole('img', { name: /QR code of the encrypted key/ }).count()).toBe(0);
  });

  it('lists the new key and keeps it after locking and unlocking', async () => {
    // Key Details is its own screen (Figma layout), so go back to the list first.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect.poll(() => page.getByRole('button', { name: /^Work laptop,/ }).isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect.poll(() => page.getByRole('button', { name: /^Work laptop,/ }).isVisible()).toBe(true);
  });

  it("copies a key's public key from the popup", async () => {
    const [stored] = await storedKeys();
    const popup = await context.newPage();
    await popup.goto(new URL('popup.html', (await serviceWorker()).url()).toString());
    await popup.getByRole('button', { name: 'Copy public key of Work laptop' }).click();
    await expect.poll(() => popup.evaluate(() => navigator.clipboard.readText())).toBe(readKeyPublicInfo(stored!.container)!.publicKey);
    await popup.close();
  });
});
