/**
 * Opt-in check that both time sources answer the clock check's request with a
 * usable Date header and no redirect. Run with `npm run test:live`; needs the
 * network. The extension-side check (host permissions let the worker read the
 * header) is `test/e2e/time-sources.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { checkRemoteReadiness, parseHttpDate, TIME_SOURCES } from '../../src/backup/remote-readiness.js';

const live = process.env.VAULT_LIVE_TESTS === '1';

describe.skipIf(!live)('clock check time sources (live)', () => {
  it.each(TIME_SOURCES)('%s answers HEAD with an RFC 1123 Date and no redirect', async (url) => {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store', redirect: 'error' });
    expect(parseHttpDate(response.headers.get('Date') ?? '')).not.toBeNull();
  });

  it('reports this machine ready (its clock is synchronized)', async () => {
    expect(await checkRemoteReadiness({ fetch, now: () => Date.now(), isOnline: () => true })).toBe('ready');
  });
});
