/**
 * Opt-in (`VAULT_LIVE_TESTS=1 npm run test:e2e`): needs the network. Proves the
 * manifest's host permissions let the service worker read the `Date` header of
 * each clock-check time source. Without a host permission the request is a
 * CORS request and `Date`, not being a CORS-safelisted header, reads as null.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Worker } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseHttpDate, TIME_SOURCES } from '../../src/backup/remote-readiness.js';

const live = process.env.VAULT_LIVE_TESTS === '1';
const extensionDir = resolve(import.meta.dirname, '../../dist/extension');

let profileDir: string;
let context: BrowserContext;

async function serviceWorker(): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

describe.skipIf(!live)('clock check from the service worker (live)', () => {
  beforeAll(async () => {
    profileDir = await mkdtemp(join(tmpdir(), 'vault-extension-e2e-'));
    context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    });
  });

  afterAll(async () => {
    await context?.close();
    await rm(profileDir, { recursive: true, force: true });
  });

  it.each(TIME_SOURCES)('reads the Date header of %s', async (url) => {
    // The same request options as `fetchServerTime`.
    const date = await (await serviceWorker()).evaluate(async (u) => {
      const response = await fetch(u, { method: 'HEAD', cache: 'no-store', redirect: 'error', credentials: 'omit' });
      return response.headers.get('Date');
    }, url);
    expect(parseHttpDate(date ?? '')).not.toBeNull();
  });
});
