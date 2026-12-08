/**
 * Takes screenshots of every screen of the built extension for design review.
 * The design is dark only (docs/design.md). Not part of `npm test`.
 *
 *   npm run build && node scripts/screenshots.mjs [outDir]
 *
 * Drives the real UI in headless Chromium with the Android golden Vault Key,
 * the same way the e2e tests do. The browser resolves no host names, so the
 * backup sources show as failed, which is a useful state to review.
 */
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '..');
const extensionDir = resolve(root, 'dist/extension');
const outDir = resolve(process.argv[2] ?? join(root, 'dist/screenshots'));
const goldenDir = resolve(root, 'test/golden/android'); // the committed copy of Android's golden vectors
const vectors = JSON.parse(await readFile(join(goldenDir, 'crypto-vectors.json'), 'utf8'));
const PEM = vectors.keys.encryptedEd25519Pem;
const PASSPHRASE = 'phase1-test-passphrase'; // the golden fixture's passphrase (test/golden/vectors.ts)
const QUORUM_KEY = 'vaultKeyBackup';

await mkdir(outDir, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'vault-shots-'));
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1200, height: 800 },
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
});
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
const base = new URL('.', worker.url()).toString();
const page = await context.newPage();

/** Screenshot of the current page. */
async function shot(target, name, options = {}) {
  await target.screenshot({ path: join(outDir, `${name}.png`), ...options });
}

try {
  await page.goto(`${base}app.html`);
  await page.getByRole('heading', { name: 'Vault by ZenTen' }).waitFor();
  await shot(page, '01-get-started');

  await page.getByRole('button', { name: 'Recover VaultKey' }).click();
  await page.getByRole('heading', { name: 'Secret Combinations' }).waitFor();
  await shot(page, '02-recover', { fullPage: true });
  await page.getByRole('button', { name: 'Back' }).click();

  await page.getByRole('button', { name: 'Login with QR Code' }).click();
  await page.getByRole('heading', { name: 'Login with QR Code' }).waitFor();
  await page.waitForTimeout(500);
  await shot(page, '03-qr-login');
  await page.getByRole('button', { name: 'Back' }).click();

  await page.getByRole('button', { name: 'Login with VaultKey' }).click();
  await page.getByRole('heading', { name: 'VaultKey', exact: true }).waitFor();
  await shot(page, '04-paste-key');
  // Copy, then Ctrl+V on the screen, as a keyboard user pastes (see paste-setup.test.ts).
  await page.evaluate((value) => navigator.clipboard.writeText(value), PEM);
  await page.keyboard.press('Control+V');
  await page.getByLabel('VaultKey Passphrase').fill('Password1!');
  await page.waitForTimeout(500);
  await shot(page, '05-passphrase-strength');
  await page.getByLabel('VaultKey Passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
  await page.getByRole('heading', { name: 'Keys' }).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
  await shot(page, '06-keys-empty');

  // Reach Create New Key by saving backup quorum, as the e2e tests do.
  const fingerprint = vectors.vectors[0].sshFingerprint;
  await worker.evaluate(([key, fp]) => chrome.storage.local.set({ [key]: { version: 1, fingerprint: fp, quorumReached: true, lastRunAt: null, sources: {} } }), [QUORUM_KEY, fingerprint]);
  await page.reload();
  await page.getByRole('button', { name: 'Create New Key' }).click();
  await shot(page, '07-create-key');
  await page.getByLabel('VaultKey Passphrase').fill(PASSPHRASE);
  await page.getByLabel('Key Name').fill('Work laptop');
  await page.getByRole('button', { name: 'Create Key' }).click();
  await page.getByRole('heading', { name: 'Export Key' }).waitFor();
  await shot(page, '08-export-key');
  await page.getByRole('button', { name: 'Copy Key' }).click();
  await page.getByRole('heading', { name: 'Confirm Backup' }).waitFor();
  const exported = await page.evaluate(() => navigator.clipboard.readText());
  await shot(page, '09-confirm-backup');
  await page.getByLabel('Saved key').fill(exported);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByRole('heading', { name: 'Key Details' }).waitFor();
  await page.waitForTimeout(800);
  await shot(page, '10-key-details', { fullPage: true });

  // A narrow window, about the width of a side panel.
  await page.setViewportSize({ width: 400, height: 900 });
  await shot(page, '11-key-details-narrow', { fullPage: true });
  await page.setViewportSize({ width: 1200, height: 800 });

  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('heading', { name: 'Keys' }).waitFor();
  await shot(page, '11b-keys');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  await shot(page, '11c-settings');
  await page.getByRole('button', { name: /^Backups/ }).click();
  await page.getByRole('heading', { name: 'Backups' }).waitFor();
  await page.waitForTimeout(500);
  await shot(page, '12-backups', { fullPage: true });

  // The popup, unlocked, then locked.
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 400, height: 560 });
  await popup.goto(`${base}popup.html`);
  await popup.getByRole('button', { name: /Copy public key/ }).waitFor();
  await shot(popup, '13-popup-unlocked', { fullPage: true });
  await popup.getByRole('button', { name: 'Lock' }).click();
  await popup.getByText('Locked').waitFor();
  await shot(popup, '14-popup-locked', { fullPage: true });

  await page.bringToFront();
  await page.getByLabel('VaultKey Passphrase').waitFor();
  await shot(page, '15-unlock');

  // The side panel's page at a typical panel width, with "Open in Tab" on top.
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 360, height: 800 });
  await panel.goto(`${base}sidepanel.html`);
  await panel.getByLabel('VaultKey Passphrase').waitFor();
  await shot(panel, '16-side-panel-unlock');
  console.log(`Screenshots written to ${outDir}`);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
