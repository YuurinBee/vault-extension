/**
 * The check that runs before any remote backup work: is there internet, and
 * is this computer's clock right?
 *
 * Backups are signed and timestamped (Nostr events carry `created_at`; Brave
 * Sync derives its 25th word from the date), so a wrong clock would produce
 * records that relays reject or that sort wrongly against Android's copies.
 *
 * Source of truth: `RemoteOperationPrecondition` and `ServerTimeClient` in
 * `vault-kotlin/app/src/main/java/app/zenten/vault/ui/availability/AppAccessGuard.kt`,
 * and how `SetupService` and `KeyConsolidationWorker` act on its result:
 * - No internet: blocked.
 * - Clock more than 2 minutes off the server time: blocked.
 * - No time source answered: **allowed**. An outage of the time sources is
 *   not evidence that the clock is wrong; the backup writes then fail or
 *   succeed on their own.
 * - Otherwise: ready.
 *
 * The server time is the HTTP `Date` header of a `HEAD` request, corrected by
 * half the round trip (the header is stamped somewhere during the request; the
 * midpoint bounds the error). Sources are tried in order and the first usable
 * answer wins.
 *
 * Plain logic with injected dependencies, so it is unit tested in Node.
 */

export type RemoteReadiness = 'ready' | 'no-internet' | 'device-time-incorrect' | 'time-unverifiable';

/**
 * Time sources, in order. Android lists `https://cloudflare.com`, which
 * redirects to `https://www.cloudflare.com/`; OkHttp follows the redirect, so
 * the `Date` Android reads comes from `www.cloudflare.com`. The extension asks
 * that host directly: same server, one hop fewer, and one host permission
 * instead of two (a followed redirect needs permission for both hosts before
 * the extension may read the final response's headers).
 */
export const TIME_SOURCES = ['https://www.google.com/generate_204', 'https://www.cloudflare.com/'] as const;

/** Largest accepted difference between this clock and the server time (Android: `MAX_CLOCK_SKEW_MILLIS`). */
export const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;

/** Per-source time limit (Android: OkHttp `callTimeout(10, SECONDS)`). */
export const TIME_SOURCE_TIMEOUT_MS = 10_000;

export interface RemoteReadinessDeps {
  /** `fetch`. The extension needs host permission for each time source to read `Date`. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  now(): number;
  /**
   * `navigator.onLine`. Weaker than Android's "validated internet": `false`
   * reliably means offline, but `true` only means a network is attached. When
   * it is `true` but no source answers, the result is `time-unverifiable`,
   * which is what Android reports for a validated network whose time sources
   * are down.
   */
  isOnline(): boolean;
}

/**
 * Parses an HTTP `Date` header (RFC 1123, e.g. `Thu, 03 Dec 2026 05:31:04 GMT`).
 * Returns `null` for anything else. `Date.parse` alone is too lenient (it
 * accepts many formats and local-time strings), so the shape is checked first.
 */
export function parseHttpDate(value: string): number | null {
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())) return null;
  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : millis;
}

/**
 * Server time in ms since the epoch, from the first source that answers with
 * a valid `Date` header. Throws when none does.
 */
export async function fetchServerTime(deps: RemoteReadinessDeps): Promise<number> {
  for (const url of TIME_SOURCES) {
    try {
      const startedAt = deps.now();
      const response = await deps.fetch(url, {
        method: 'HEAD',
        // Never a cached answer: its Date would be as old as the cache entry.
        cache: 'no-store',
        // Not following redirects keeps the read on the host we have permission for.
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(TIME_SOURCE_TIMEOUT_MS),
      });
      const completedAt = deps.now();
      const header = response.headers.get('Date');
      const serverMillis = header === null ? null : parseHttpDate(header);
      if (serverMillis === null) continue;
      return serverMillis + (completedAt - startedAt) / 2;
    } catch {
      // Network error, timeout or refused redirect: try the next source.
    }
  }
  throw new Error('No time source answered with a valid Date header');
}

export async function checkRemoteReadiness(deps: RemoteReadinessDeps): Promise<RemoteReadiness> {
  if (!deps.isOnline()) return 'no-internet';
  let serverMillis: number;
  try {
    serverMillis = await fetchServerTime(deps);
  } catch {
    return 'time-unverifiable';
  }
  return Math.abs(deps.now() - serverMillis) > MAX_CLOCK_SKEW_MS ? 'device-time-incorrect' : 'ready';
}

/**
 * Whether remote work must wait. Only proven problems block: an unverifiable
 * time is allowed, as on Android (`SetupService.blockedRemoteOperation`).
 */
export function blocksRemoteWork(readiness: RemoteReadiness): boolean {
  return readiness === 'no-internet' || readiness === 'device-time-incorrect';
}
