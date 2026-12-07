/**
 * Login with QR Code in the built extension, with Chromium's fake camera
 * playing a video of a QR code drawn the way the Android app shows it.
 * Each case launches its own browser, because the fake camera's video and
 * the permission answer are fixed per launch.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decodeOpenSSHPem } from 'meltify-ts';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright-core';
import { afterEach, describe, expect, it } from 'vitest';
import { VAULT_KEY_STORAGE_KEY } from '../../src/storage/vault-key-record.js';
import { cryptoVectors, ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';
import { qrY4m } from '../onboarding/qr-frame.js';
import { extensionArgs } from './offline-args.js';

const extensionDir = resolve(import.meta.dirname, '../../dist/extension');
const container = decodeOpenSSHPem(cryptoVectors.keys.encryptedEd25519Pem).b64;
const exportText = (label: string) =>
  [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    container,
    '-----END OPENSSH PRIVATE KEY-----',
    'unixTimestamp:1764504000000123',
    `label:${label}`,
    'createdAt:Nov 30, 2025',
  ].join('\n');

let dir: string | undefined;
let context: BrowserContext | undefined;

afterEach(async () => {
  await context?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
  context = undefined;
  dir = undefined;
});

/** Opens the app in a browser whose camera shows `qrText`; `allowCamera` answers the permission prompt. */
async function openWithCamera(qrText: string, allowCamera = true): Promise<{ page: Page; worker: Worker }> {
  dir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
  const video = join(dir, 'camera.y4m');
  await writeFile(video, qrY4m(qrText));
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [
      ...extensionArgs(extensionDir),
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${video}`,
      allowCamera ? '--use-fake-ui-for-media-stream' : '--deny-permission-prompts',
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  await page.goto(new URL('app.html', worker.url()).toString());
  await page.getByRole('button', { name: 'Login with QR Code' }).click();
  return { page, worker };
}

describe('Login with QR Code', () => {
  it('scans the Vault Key code, releases the camera, and opens the Vault with the passphrase', async () => {
    const { page, worker } = await openWithCamera(exportText('VaultKey'));
    await expect.poll(() => page.getByLabel('VaultKey Passphrase').isVisible()).toBe(true);
    // The scan step hands over to the shared passphrase step.
    expect(await page.getByRole('heading', { name: 'Enter Passphrase' }).isVisible()).toBe(true);
    expect(await page.locator('video').count()).toBe(0);

    await page.getByLabel('VaultKey Passphrase').fill(ENCRYPTED_FIXTURE_PASSPHRASE);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    await expect.poll(() => page.getByRole('button', { name: 'Lock' }).isVisible()).toBe(true);
    const local = await worker.evaluate(() => chrome.storage.local.get(null));
    expect(local[VAULT_KEY_STORAGE_KEY]).toEqual({ version: 1, container, fingerprint: cryptoVectors.vectors[0]!.sshFingerprint });
  });

  it('explains a code that is not the Vault Key and keeps scanning', async () => {
    const { page, worker } = await openWithCamera(exportText('github'));
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('associated key');
    expect(await page.locator('video').count()).toBe(1);
    expect(await worker.evaluate(() => chrome.storage.local.get(null))).toEqual({});
  });

  it('explains a refused camera and offers to try again', async () => {
    const { page } = await openWithCamera(exportText('VaultKey'), false);
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('Camera access is off');
    expect(await page.getByRole('button', { name: 'Try again' }).isVisible()).toBe(true);
  });
});
