/**
 * The clock and network check, against Android's `RemoteOperationPrecondition`
 * rules: offline and a clock more than 2 minutes off block; an unreachable
 * time source does not.
 */
import { describe, expect, it } from 'vitest';
import {
  blocksRemoteWork,
  checkRemoteReadiness,
  MAX_CLOCK_SKEW_MS,
  parseHttpDate,
  TIME_SOURCES,
  type RemoteReadiness,
  type RemoteReadinessDeps,
} from '../../src/backup/remote-readiness.js';

const SERVER_TIME = Date.UTC(2026, 11, 3, 5, 31, 4); // whole second, as HTTP Date has
const HTTP_DATE = 'Thu, 03 Dec 2026 05:31:04 GMT';

type Answer = { date?: string } | 'network-error';

/**
 * Deps over a scripted fetch. Each request takes `roundTripMs` on a fake clock
 * that starts at `localTime`.
 */
function deps(options: { localTime: number; answers: Answer[]; online?: boolean; roundTripMs?: number }) {
  const clock = { now: options.localTime };
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const answers = [...options.answers];
  const d: RemoteReadinessDeps = {
    now: () => clock.now,
    isOnline: () => options.online ?? true,
    async fetch(url, init) {
      requests.push({ url, init });
      clock.now += options.roundTripMs ?? 0;
      const answer = answers.shift() ?? 'network-error';
      if (answer === 'network-error') throw new TypeError('Failed to fetch');
      return new Response(null, { status: 204, headers: answer.date === undefined ? {} : { Date: answer.date } });
    },
  };
  return { d, requests, clock };
}

describe('checkRemoteReadiness', () => {
  it('is ready when the clock matches the first source', async () => {
    const { d, requests } = deps({ localTime: SERVER_TIME, answers: [{ date: HTTP_DATE }] });
    expect(await checkRemoteReadiness(d)).toBe('ready');
    expect(requests.map((r) => r.url)).toEqual([TIME_SOURCES[0]]);
  });

  it('sends an uncached HEAD that does not follow redirects and has a timeout', async () => {
    const { d, requests } = deps({ localTime: SERVER_TIME, answers: [{ date: HTTP_DATE }] });
    await checkRemoteReadiness(d);
    expect(requests[0]!.init).toMatchObject({ method: 'HEAD', cache: 'no-store', redirect: 'error', credentials: 'omit' });
    expect(requests[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports no internet without asking any source', async () => {
    const { d, requests } = deps({ localTime: SERVER_TIME, answers: [{ date: HTTP_DATE }], online: false });
    expect(await checkRemoteReadiness(d)).toBe('no-internet');
    expect(requests).toEqual([]);
  });

  it.each([
    ['exactly 2 minutes fast', MAX_CLOCK_SKEW_MS, 'ready'],
    ['exactly 2 minutes slow', -MAX_CLOCK_SKEW_MS, 'ready'],
    ['just over 2 minutes fast', MAX_CLOCK_SKEW_MS + 1, 'device-time-incorrect'],
    ['just over 2 minutes slow', -MAX_CLOCK_SKEW_MS - 1, 'device-time-incorrect'],
    ['an hour off', 3_600_000, 'device-time-incorrect'],
  ])('with a clock %s it reports %s', async (_name, skew, expected) => {
    const { d } = deps({ localTime: SERVER_TIME + skew, answers: [{ date: HTTP_DATE }] });
    expect(await checkRemoteReadiness(d)).toBe(expected);
  });

  it('adds half the round trip to the server time', async () => {
    // The request takes 60 s. The server time at the midpoint is 05:31:34, and
    // the local clock reads 05:32:04 at the end, so the skew is 30 s: ready.
    // Without the correction it would look 60 s off; with a full round trip, 0 s.
    const roundTripMs = 60_000;
    const { d, clock } = deps({ localTime: SERVER_TIME, answers: [{ date: HTTP_DATE }], roundTripMs });
    expect(await checkRemoteReadiness(d)).toBe('ready');
    expect(clock.now - (SERVER_TIME + roundTripMs / 2)).toBe(30_000);

    // Same request with the local clock 100 s fast: 130 s skew after correction.
    const fast = deps({ localTime: SERVER_TIME + 100_000, answers: [{ date: HTTP_DATE }], roundTripMs });
    expect(await checkRemoteReadiness(fast.d)).toBe('device-time-incorrect');
  });

  it.each([
    ['a network error', 'network-error' as const],
    ['no Date header', {}],
    ['an unparseable Date header', { date: 'yesterday' }],
  ])('falls back to the second source after %s', async (_name, first) => {
    const { d, requests } = deps({ localTime: SERVER_TIME, answers: [first, { date: HTTP_DATE }] });
    expect(await checkRemoteReadiness(d)).toBe('ready');
    expect(requests.map((r) => r.url)).toEqual([...TIME_SOURCES]);
  });

  it('reports the time as unverifiable when no source answers', async () => {
    const { d } = deps({ localTime: SERVER_TIME, answers: ['network-error', { date: 'nonsense' }] });
    expect(await checkRemoteReadiness(d)).toBe('time-unverifiable');
  });
});

describe('blocksRemoteWork', () => {
  it.each<[RemoteReadiness, boolean]>([
    ['ready', false],
    // An outage of the time sources is not evidence of a wrong clock (Android).
    ['time-unverifiable', false],
    ['no-internet', true],
    ['device-time-incorrect', true],
  ])('%s blocks: %s', (readiness, blocks) => {
    expect(blocksRemoteWork(readiness)).toBe(blocks);
  });
});

describe('parseHttpDate', () => {
  it('reads an RFC 1123 date', () => {
    expect(parseHttpDate(HTTP_DATE)).toBe(SERVER_TIME);
  });

  it.each(['', 'yesterday', '2026-12-03T05:31:04Z', 'Thu, 03 Dec 2026 05:31:04', 'Thu, 03 Dec 2026 05:31:04 +0100', 'Thu, 99 Dec 2026 05:31:04 GMT'])(
    'refuses %j',
    (value) => {
      expect(parseHttpDate(value)).toBeNull();
    },
  );
});
