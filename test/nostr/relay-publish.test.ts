/**
 * Relay publish protocol, against a scripted fake relay, following
 * `NostrRelayService.publishToRelay`: accepted on OK true or an "already
 * exists" duplicate naming the event; AUTH answered and the event resent on
 * the same connection; up to 3 attempts; typed failures otherwise.
 */
import { finalizeEvent, generateSecretKey, verifyEvent, type Event } from 'nostr-tools/pure';
import { describe, expect, it } from 'vitest';
import { RelayAuthError, RelayConnectionError, RelayTimeoutError } from '../../src/nostr/relay-fetch.js';
import {
  isIdempotentDuplicate,
  publishEventToRelay,
  RelayRejectedError,
} from '../../src/nostr/relay-publish.js';
import { FakeRelay, type Script } from './fake-relay.js';

const URL = 'wss://relay.test';
const key = generateSecretKey();
const event: Event = JSON.parse(
  JSON.stringify(finalizeEvent({ kind: 37_801, tags: [['d', 'vaultkey']], content: 'x', created_at: 1 }, key)),
) as Event;

function run(script: Script, options: { auth?: boolean; timeoutMs?: number; onConnect?: (relay: FakeRelay) => void } = {}) {
  let relay!: FakeRelay;
  const promise = publishEventToRelay({
    url: URL,
    event,
    authPrivateKey: options.auth === false ? undefined : key,
    timeoutMs: options.timeoutMs ?? 1_000,
    webSocketFactory: () => (relay = new FakeRelay(script, options.onConnect)),
  });
  return { promise, relay: () => relay };
}

const eventSends = (relay: FakeRelay) => relay.sent.filter(([type]) => type === 'EVENT');

/** Accepts our AUTH, and the event only once authenticated. */
function authGatedRelay(options: { challengeOnConnect: boolean }): { script: Script; onConnect?: (r: FakeRelay) => void } {
  let authenticated = false;
  return {
    onConnect: options.challengeOnConnect ? (r) => r.push('AUTH', 'challenge-1') : undefined,
    script: (r, [type, payload]) => {
      if (type === 'AUTH') {
        const auth = payload as Event;
        authenticated = verifyEvent(auth) && auth.kind === 22_242;
        r.push('OK', auth.id, authenticated, '');
      }
      if (type === 'EVENT') {
        if (authenticated) r.push('OK', event.id, true, '');
        else {
          if (!options.challengeOnConnect) r.push('AUTH', 'challenge-1');
          r.push('OK', event.id, false, 'auth-required: sign in first');
        }
      }
    },
  };
}

describe('publishEventToRelay', () => {
  it('resolves on OK true after one EVENT', async () => {
    const { promise, relay } = run((r, [type]) => {
      if (type === 'EVENT') r.push('OK', event.id, true, '');
    });
    await expect(promise).resolves.toBeUndefined();
    expect(relay().sent).toEqual([['EVENT', JSON.parse(JSON.stringify(event))]]);
    expect(relay().closed).toBe(true);
  });

  it('treats "already exists" naming this event as success', async () => {
    const { promise } = run((r, [type]) => {
      if (type === 'EVENT') r.push('OK', event.id, false, `error: event ${event.id} already exists`);
    });
    await expect(promise).resolves.toBeUndefined();
  });

  it.each([
    ['answers auth-required, then challenges', false],
    ['challenges on connect', true],
  ])('authenticates when the relay %s, then resends on the same connection', async (_name, challengeOnConnect) => {
    const relay = authGatedRelay({ challengeOnConnect });
    const { promise, relay: socket } = run(relay.script, { onConnect: relay.onConnect });
    await expect(promise).resolves.toBeUndefined();
    const auth = socket().sent.find(([type]) => type === 'AUTH')![1] as Event;
    expect(auth.tags).toEqual(expect.arrayContaining([['relay', URL], ['challenge', 'challenge-1']]));
  });

  it('fails with RelayAuthError when the relay rejects our AUTH', async () => {
    const { promise } = run(
      (r, [type, payload]) => {
        if (type === 'EVENT') r.push('OK', event.id, false, 'auth-required: sign in');
        if (type === 'AUTH') r.push('OK', (payload as Event).id, false, 'restricted: not allowed');
      },
      { onConnect: (r) => r.push('AUTH', 'c') },
    );
    await expect(promise).rejects.toBeInstanceOf(RelayAuthError);
  });

  it('fails with RelayAuthError when auth is required and no key was given', async () => {
    const { promise, relay } = run(
      (r, [type]) => {
        if (type === 'EVENT') r.push('OK', event.id, false, 'auth-required: sign in');
      },
      { auth: false, onConnect: (r) => r.push('AUTH', 'c') },
    );
    await expect(promise).rejects.toBeInstanceOf(RelayAuthError);
    expect(relay().sent.some(([type]) => type === 'AUTH')).toBe(false);
  });

  it('retries a plain rejection up to 3 sends, then reports the reason', async () => {
    const { promise, relay } = run((r, [type]) => {
      if (type === 'EVENT') r.push('OK', event.id, false, 'rate-limited: slow down');
    });
    await expect(promise).rejects.toThrow(RelayRejectedError);
    await expect(promise).rejects.toThrow(/rate-limited/);
    expect(eventSends(relay())).toHaveLength(3);
  });

  it('succeeds when a retry is accepted', async () => {
    let sends = 0;
    const { promise, relay } = run((r, [type]) => {
      if (type === 'EVENT') r.push('OK', event.id, ++sends === 2, sends === 2 ? '' : 'error: try again');
    });
    await expect(promise).resolves.toBeUndefined();
    expect(eventSends(relay())).toHaveLength(2);
  });

  it('resends after an attempt times out and gives up after 3 with RelayTimeoutError', async () => {
    const { promise, relay } = run(() => {}, { timeoutMs: 20 });
    await expect(promise).rejects.toBeInstanceOf(RelayTimeoutError);
    expect(eventSends(relay())).toHaveLength(3);
  });

  it('times out waiting for authentication that never completes', async () => {
    const { promise } = run(
      (r, [type]) => {
        if (type === 'EVENT') r.push('OK', event.id, false, 'auth-required: sign in');
        // Never answers the AUTH.
      },
      { timeoutMs: 20, onConnect: (r) => r.push('AUTH', 'c') },
    );
    await expect(promise).rejects.toThrow(/authentication/);
  });

  it('ignores OK frames for other events', async () => {
    const { promise } = run((r, [type]) => {
      if (type === 'EVENT') {
        r.push('OK', 'f'.repeat(64), true, '');
        r.push('OK', event.id, true, '');
      }
    });
    await expect(promise).resolves.toBeUndefined();
  });

  it('reports a dropped connection as RelayConnectionError', async () => {
    const { promise } = run((r, [type]) => {
      if (type === 'EVENT') r.onclose?.({});
    });
    await expect(promise).rejects.toBeInstanceOf(RelayConnectionError);
  });

  it('refuses a tampered copy of a verified event (no cached verdict) without connecting', async () => {
    // Verify first so nostr-tools caches `true` on the original, which a
    // spread copies along with the fields.
    expect(verifyEvent(event)).toBe(true);
    let connected = false;
    await expect(
      publishEventToRelay({
        url: URL,
        event: { ...event, content: 'tampered' },
        webSocketFactory: () => {
          connected = true;
          return new FakeRelay(() => {});
        },
      }),
    ).rejects.toThrow(/invalid/);
    expect(connected).toBe(false);
  });
});

describe('isIdempotentDuplicate (Android parity)', () => {
  const id = event.id;
  it.each([
    [`already exists: ${id}`, true],
    [`Event ${id.toUpperCase()} Already Exists`, true],
    ['duplicate: already have this event', false],
    ['already exists', false],
    [`already exists: ${id}0`, false],
    [`already exists: 0${id}`, false],
    [`blocked: ${id}`, false],
  ])('%j → %s', (message, expected) => {
    expect(isIdempotentDuplicate(id, message)).toBe(expected);
  });
});
