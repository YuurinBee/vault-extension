/**
 * Recover VaultKey through the real UI, in the built extension, on a fresh
 * profile. Only the checks made before any network request are exercised:
 * the test suite never contacts the production relays or Brave Sync servers.
 * The lookup itself is covered by unit tests over fakes.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const extensionDir = resolve(import.meta.dirname, '../../dist/extension');
/** "abandon" ×23 + "art": a valid BIP-39 checksum, as 1-based word positions. */
const VALID = [...Array<number>(23).fill(1), wordlist.indexOf('art') + 1];

let profileDir: string;
let context: BrowserContext;
let page: Page;

async function serviceWorker(): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

const box = (row: number, column: number) => page.getByLabel(`Secret Combination ${row}, value ${column}`);

async function fill(values: Array<number | string>): Promise<void> {
  for (const [index, value] of values.entries()) {
    await box(Math.floor(index / 3) + 1, (index % 3) + 1).fill(String(value));
  }
}

beforeAll(async () => {
  profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  page = await context.newPage();
  await page.goto(new URL('app.html', (await serviceWorker()).url()).toString());
});

afterAll(async () => {
  await context?.close();
  await rm(profileDir, { recursive: true, force: true });
});

describe('Recover VaultKey', () => {
  it('opens from Get started with 8 rows of 3 boxes', async () => {
    await page.getByRole('button', { name: 'Recover VaultKey' }).click();
    await expect.poll(() => page.getByRole('heading', { name: 'Recover VaultKey' }).isVisible()).toBe(true);
    expect(await page.getByLabel(/^Secret Combination \d, value \d$/).count()).toBe(24);
  });

  it('marks out-of-range values, and accepts digits only', async () => {
    await fill([...VALID.slice(0, 23), 2049]);
    await box(1, 1).fill('12a');
    expect(await box(1, 1).inputValue()).toBe('12');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('from 1 to 2048 in every box');
    expect(await box(8, 3).getAttribute('aria-invalid')).toBe('true');
    expect(await box(1, 2).getAttribute('aria-invalid')).toBe('false');
  });

  it('refuses values that fail the BIP-39 checksum', async () => {
    await fill(Array<number>(24).fill(1));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('not valid');
  });

  it('fills every box from 24 pasted numbers', async () => {
    await fill(Array<string>(24).fill(''));
    await box(1, 1).focus();
    await page.evaluate((text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, VALID.join(' - '));
    await expect.poll(() => box(8, 3).inputValue()).toBe(String(VALID[23]));
  });

  it('then asks for the passphrase; the worker refuses a weak one before any lookup', async () => {
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('VaultKey passphrase').fill('Password1!');
    await page.getByRole('button', { name: 'Recover VaultKey' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('length and strength rules');
    expect(await (await serviceWorker()).evaluate(() => chrome.storage.local.get(null))).toEqual({});
  });

  it('keeps the values when going back', async () => {
    await page.getByRole('button', { name: 'Back' }).click();
    expect(await box(8, 3).inputValue()).toBe(String(VALID[23]));
  });
});
