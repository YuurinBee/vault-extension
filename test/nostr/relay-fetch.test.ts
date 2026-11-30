/**
 * Relay read protocol, against a scripted fake relay. Covers the two relay
 * behaviors seen live: kbckp2 sends AUTH but answers without it, and kbckp1
 * answers the first REQ with `CLOSED auth-required:` until AUTH succeeds.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RelayAuthError,
  RelayClosedError,
  RelayConnectionError,
  RelayTimeoutError,
  fetchEventsFromRelay,
  type WebSocketLike,
} from '../../src/nostr/relay-fetch.js';

const KIND = 37_801;
const URL = 'wss://relay.test';

type Script = (relay: FakeRelay, message: unknown[]) => void;

/** A fake socket that hands every client frame to a script playing the relay. */
class FakeRelay implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  sent: unknown[][] = [];
  closed = false;

  constructor(private readonly script: Script, private readonly onConnect?: (relay: FakeRelay) => void) {
    queueMicrotask(() => {
      this.readyState = 1;
      this.onConnect?.(this);
      this.onopen?.({});
    });
  }

  send(data: string): void {
    const message = JSON.parse(data) as unknown[];
    this.sent.push(message);
    queueMicrotask(() => this.script(this, message));
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  push(...frame: unknown[]): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function plainEvent(key: Uint8Array, overrides: Partial<{ kind: number; content: string }> = {}): Event {
  const signed = finalizeEvent(
    { kind: overrides.kind ?? KIND, tags: [['d', 'vaultkey']], content: overrides.content ?? 'x', created_at: 1 },
    key,
  );
  return JSON.parse(JSON.stringify(signed)) as Event;
}

const key = generateSecretKey();
const pubkey = getPublicKey(key);

function run(script: Script, options: { auth?: boolean; onConnect?: (relay: FakeRelay) => void; timeoutMs?: number } = {}) {
  let relay!: FakeRelay;
  const promise = fetchEventsFromRelay({
    url: URL,
    authors: [pubkey],
    kind: KIND,
    authPrivateKey: options.auth === false ? undefined : key,
    timeoutMs: options.timeoutMs ?? 1_000,
    webSocketFactory: () => (relay = new FakeRelay(script, options.onConnect)),
  });
  return { promise, relay: () => relay };
}

describe('fetchEventsFromRelay', () => {
  it('returns matching events on EOSE from an open relay', async () => {
    const event = plainEvent(key);
    const { promise, relay } = run((r, [type, id]) => {
      if (type === 'REQ') {
        r.push('EVENT', id, event);
        r.push('EOSE', id);
      }
    });
    expect((await promise).map((e) => e.id)).toEqual([event.id]);
    expect(relay().sent[0]).toEqual(['REQ', expect.any(String), { authors: [pubkey], kinds: [KIND] }]);
    expect(relay().sent.at(-1)).toEqual(['CLOSE', expect.any(String)]);
    expect(relay().closed).toBe(true);
  });

  it('returns an empty list when the relay has nothing (absence, not failure)', async () => {
    const { promise } = run((r, [type, id]) => {
      if (type === 'REQ') r.push('EOSE', id);
    });
    expect(await promise).toEqual([]);
  });

  it('drops events with a bad signature, another author, another kind, or a duplicate ID', async () => {
    const good = plainEvent(key);
    const stranger = plainEvent(generateSecretKey());
    const wrongKind = plainEvent(key, { kind: 37_802 });
    const tampered = { ...plainEvent(key), content: 'changed' };
    const { promise } = run((r, [type, id]) => {
      if (type !== 'REQ') return;
      for (const event of [good, good, stranger, wrongKind, tampered, 'junk', null]) r.push('EVENT', id, event);
      r.push('EOSE', id);
    });
    expect((await promise).map((e) => e.id)).toEqual([good.id]);
  });

  /**
   * kbckp2 behavior: challenges on connect, never refuses, but hides the
   * owner's events from a REQ it answers before auth. The AUTH OK is sent on a
   * later timer tick so the first REQ is always answered unauthenticated.
   */
  function silentlyProtectedRelay(event: Event | null, okDelayed = true): Script {
    let authed = false;
    return (r, [type, second]) => {
      if (type === 'REQ') {
        if (authed && event) r.push('EVENT', second, event);
        r.push('EOSE', second);
      }
      if (type === 'AUTH') {
        const ok = () => {
          authed = true;
          r.push('OK', (second as Event).id, true, '');
        };
        if (okDelayed) setTimeout(ok, 0);
        else ok();
      }
    };
  }

  it('signs the challenge as a valid NIP-42 event', async () => {
    const { promise, relay } = run(silentlyProtectedRelay(null), { onConnect: (r) => r.push('AUTH', 'challenge-1') });
    await promise;
    const auth = relay().sent.find(([type]) => type === 'AUTH');
    expect(auth).toBeDefined();
    const authEvent = auth![1] as Event;
    expect(verifyEvent(authEvent)).toBe(true);
    expect(authEvent.kind).toBe(22_242);
    expect(authEvent.pubkey).toBe(pubkey);
    expect(authEvent.tags).toEqual(expect.arrayContaining([['relay', URL], ['challenge', 'challenge-1']]));
  });

  it.each([
    ['after the pre-auth EOSE', true],
    ['before the pre-auth EOSE', false],
  ])(
    'asks again after auth when a challenging relay answered the first REQ unauthenticated (OK %s)',
    async (_name, okDelayed) => {
      const event = plainEvent(key);
      const { promise, relay } = run(silentlyProtectedRelay(event, okDelayed), {
        onConnect: (r) => r.push('AUTH', 'challenge-k2'),
      });
      expect((await promise).map((e) => e.id)).toEqual([event.id]);
      const sent = relay().sent.map(([type]) => type);
      expect(sent.filter((type) => type === 'REQ')).toHaveLength(2);
      // The pre-auth subscription is closed before the second REQ.
      expect(sent.indexOf('CLOSE')).toBeLessThan(sent.lastIndexOf('REQ'));
    },
  );

  it('sends a single REQ when the relay never challenges', async () => {
    const { promise, relay } = run((r, [type, id]) => {
      if (type === 'REQ') r.push('EOSE', id);
    });
    await promise;
    expect(relay().sent.filter(([type]) => type === 'REQ')).toHaveLength(1);
  });

  /**
   * A relay that refuses the first REQ, then serves the REQ that follows a
   * successful AUTH. `okDelayed` sends the AUTH OK on a later timer tick, so
   * it arrives after the CLOSED; otherwise it arrives before.
   */
  function protectedRelay(event: Event, okDelayed: boolean): Script {
    let reqCount = 0;
    return (r, [type, second]) => {
      if (type === 'REQ') {
        reqCount++;
        if (reqCount === 1) r.push('CLOSED', second, 'auth-required: authentication required');
        else {
          r.push('EVENT', second, event);
          r.push('EOSE', second);
        }
      }
      if (type === 'AUTH') {
        const ok = () => r.push('OK', (second as Event).id, true, '');
        if (okDelayed) setTimeout(ok, 0);
        else ok();
      }
    };
  }

  it.each([
    ['after the CLOSED (wait for OK, then resend)', true],
    ['before the CLOSED (resend straight away)', false],
  ])('authenticates and resends the REQ once when the AUTH OK arrives %s', async (_name, okDelayed) => {
    const event = plainEvent(key);
    const { promise, relay } = run(protectedRelay(event, okDelayed), {
      onConnect: (r) => r.push('AUTH', 'challenge-2'),
    });
    expect((await promise).map((e) => e.id)).toEqual([event.id]);
    const sent = relay().sent.map(([type]) => type);
    expect(sent.filter((type) => type === 'REQ')).toHaveLength(2);
    expect(sent.filter((type) => type === 'AUTH')).toHaveLength(1);
    const reqs = relay().sent.filter(([type]) => type === 'REQ');
    expect(reqs[0]![1]).not.toBe(reqs[1]![1]);
  });

  it('waits for a challenge that arrives only after the CLOSED', async () => {
    const event = plainEvent(key);
    const script = protectedRelay(event, false);
    const { promise } = run((r, message) => {
      script(r, message);
      // Challenge sent only in reply to the refused REQ.
      if (message[0] === 'REQ' && r.sent.filter(([type]) => type === 'REQ').length === 1) r.push('AUTH', 'late');
    });
    expect((await promise).map((e) => e.id)).toEqual([event.id]);
  });

  it('fails with an auth error when auth is required and no key is given', async () => {
    const { promise } = run(
      (r, [type, id]) => {
        if (type === 'REQ') r.push('CLOSED', id, 'auth-required: authentication required');
      },
      { auth: false },
    );
    await expect(promise).rejects.toBeInstanceOf(RelayAuthError);
  });

  it('fails with an auth error when the relay rejects our AUTH', async () => {
    const { promise } = run(
      (r, [type, second]) => {
        if (type === 'REQ') r.push('CLOSED', second, 'auth-required: authentication required');
        if (type === 'AUTH') r.push('OK', (second as Event).id, false, 'restricted: not allowed');
      },
      { onConnect: (r) => r.push('AUTH', 'c') },
    );
    await expect(promise).rejects.toThrow(/rejected authentication/);
  });

  it('gives up if auth-required repeats after a successful AUTH', async () => {
    const { promise } = run(
      (r, [type, second]) => {
        if (type === 'REQ') r.push('CLOSED', second, 'auth-required: still no');
        if (type === 'AUTH') r.push('OK', (second as Event).id, true, '');
      },
      { onConnect: (r) => r.push('AUTH', 'c') },
    );
    await expect(promise).rejects.toThrow(/still requires authentication/);
  });

  it('reports other CLOSED reasons as failures', async () => {
    const { promise } = run((r, [type, id]) => {
      if (type === 'REQ') r.push('CLOSED', id, 'error: too many filters');
    });
    await expect(promise).rejects.toBeInstanceOf(RelayClosedError);
  });

  it('reports a socket error as a connection failure', async () => {
    const { promise } = run(() => {}, { onConnect: (r) => queueMicrotask(() => r.onerror?.({})) });
    await expect(promise).rejects.toBeInstanceOf(RelayConnectionError);
  });

  it('ignores frames for other subscriptions and malformed frames', async () => {
    const { promise } = run((r, [type, id]) => {
      if (type !== 'REQ') return;
      r.onmessage?.({ data: 'not json' });
      r.push('EOSE', 'someone-else');
      r.push('NOTICE', 'hello');
      r.push('EOSE', id);
    });
    expect(await promise).toEqual([]);
  });

  describe('timeouts', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('treats a relay that never sends EOSE as unreachable, not empty', async () => {
      const { promise } = run(() => {}, { timeoutMs: 8_000 });
      const assertion = expect(promise).rejects.toBeInstanceOf(RelayTimeoutError);
      await vi.advanceTimersByTimeAsync(8_000);
      await assertion;
    });
  });

  it('resolves immediately with no authors', async () => {
    await expect(fetchEventsFromRelay({ url: URL, authors: [], kind: KIND })).resolves.toEqual([]);
  });
});
