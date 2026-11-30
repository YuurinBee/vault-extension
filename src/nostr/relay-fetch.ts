/**
 * One-shot read of events from a single Nostr relay, with optional NIP-42 auth.
 *
 * Mirrors `NostrRelayService.fetchByRelay` in `vault-kotlin`: one connection,
 * one subscription, events filtered to the requested kind and authors, and a
 * clear difference between "the relay answered and has nothing" (empty list)
 * and "the relay could not be checked" (thrown error). Recovery relies on
 * that difference to tell "no backup" from "offline".
 *
 * It talks the wire protocol on a plain `WebSocket` instead of using
 * nostr-tools' `Relay` class because:
 * - nostr-tools treats an EOSE timeout as a normal EOSE, which would turn an
 *   unreachable relay into "no backup";
 * - its auto-auth rethrows a rejected AUTH as an unhandled promise rejection;
 * - reconnect and ping timers are unwanted in a short-lived service worker.
 *
 * NIP-42: when a private key is given, we answer every AUTH challenge with a
 * signed kind-22242 event. Relays protect reads in two ways, and both end with
 * one resend of the REQ, on the same connection, after the relay's AUTH OK:
 * - kbckp1 refuses the first REQ with `CLOSED auth-required:`;
 * - kbckp2 challenges on connect but answers a REQ sent before auth with an
 *   EOSE and no events. It holds the owner's events, so a REQ answered before
 *   auth completed cannot be trusted as "nothing stored".
 */
import { finalizeEvent, verifyEvent, type Event } from 'nostr-tools/pure';
import { makeAuthEvent } from 'nostr-tools/nip42';

/** Same per-attempt timeout as Android (`ATTEMPT_TIMEOUT_MILLIS`). */
export const DEFAULT_RELAY_TIMEOUT_MS = 8_000;
/** Android splits large author lists into filters of this size. */
const MAX_AUTHORS_PER_FILTER = 100;

export class RelayTimeoutError extends Error {
  override name = 'RelayTimeoutError';
}
export class RelayConnectionError extends Error {
  override name = 'RelayConnectionError';
}
/** The relay demanded NIP-42 auth and we had no key, or it rejected ours. */
export class RelayAuthError extends Error {
  override name = 'RelayAuthError';
}
/** The relay closed the subscription for a reason other than auth. */
export class RelayClosedError extends Error {
  override name = 'RelayClosedError';
}

/** The subset of the WebSocket API this module uses, so tests can inject a fake. */
export interface WebSocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RelayFetchOptions {
  url: string;
  authors: string[];
  kind: number;
  /** Signs NIP-42 challenges. Never sent to the relay. */
  authPrivateKey?: Uint8Array;
  timeoutMs?: number;
  webSocketFactory?: WebSocketFactory;
}

const OPEN = 1;

function isAuthRequired(reason: string): boolean {
  return reason.trim().toLowerCase().startsWith('auth-required:');
}

function randomSubscriptionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Fetches every valid event of `kind` by `authors` that the relay holds.
 * Resolves on EOSE; rejects on timeout, connection failure, auth failure or a
 * non-auth CLOSED.
 */
export function fetchEventsFromRelay(options: RelayFetchOptions): Promise<Event[]> {
  const {
    url,
    authors,
    kind,
    authPrivateKey,
    timeoutMs = DEFAULT_RELAY_TIMEOUT_MS,
    webSocketFactory = (target) => new WebSocket(target) as unknown as WebSocketLike,
  } = options;
  if (authors.length === 0) return Promise.resolve([]);

  const wanted = new Set(authors);
  const filters: Array<{ authors: string[]; kinds: number[] }> = [];
  const sorted = [...authors].sort();
  for (let i = 0; i < sorted.length; i += MAX_AUTHORS_PER_FILTER) {
    filters.push({ authors: sorted.slice(i, i + MAX_AUTHORS_PER_FILTER), kinds: [kind] });
  }

  return new Promise<Event[]>((resolve, reject) => {
    const events = new Map<string, Event>();
    let socket: WebSocketLike;
    let subscriptionId: string | null = null;
    let settled = false;
    // AUTH bookkeeping: the ID of our signed AUTH event and the relay's verdict.
    let authEventId: string | null = null;
    let authState: 'none' | 'pending' | 'accepted' = 'none';
    // Set when the relay closed our REQ with auth-required; the REQ is resent
    // once auth is accepted. `retried` stops an endless auth loop.
    let awaitingAuthToRetry = false;
    let retried = false;
    // Whether the current REQ was sent after the relay accepted our AUTH.
    let requestSentAuthenticated = false;

    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (subscriptionId && socket.readyState === OPEN) socket.send(JSON.stringify(['CLOSE', subscriptionId]));
        socket.close();
      } catch {
        // Closing a socket that already failed is not an error worth reporting.
      }
      if (error) reject(error);
      else resolve([...events.values()]);
    };

    const timer = setTimeout(() => {
      const stage = awaitingAuthToRetry ? 'waiting for relay authentication' : 'waiting for EOSE';
      finish(new RelayTimeoutError(`Timed out ${stage}: ${url}`));
    }, timeoutMs);

    const sendRequest = () => {
      requestSentAuthenticated = authState === 'accepted';
      subscriptionId = randomSubscriptionId();
      socket.send(JSON.stringify(['REQ', subscriptionId, ...filters]));
    };

    const answerChallenge = (challenge: string) => {
      // Like Android's RelayAuthenticator, answer every challenge when we hold a
      // key, even if the relay has not yet refused anything.
      if (!authPrivateKey || authState !== 'none') return;
      const authEvent = finalizeEvent(makeAuthEvent(url, challenge), authPrivateKey);
      authEventId = authEvent.id;
      authState = 'pending';
      socket.send(JSON.stringify(['AUTH', authEvent]));
    };

    const onClosed = (reason: string) => {
      if (!isAuthRequired(reason)) {
        finish(new RelayClosedError(`Relay closed the subscription (${reason}): ${url}`));
        return;
      }
      if (!authPrivateKey) {
        finish(new RelayAuthError(`Relay requires authentication: ${url}`));
        return;
      }
      if (retried) {
        finish(new RelayAuthError(`Relay still requires authentication after AUTH: ${url}`));
        return;
      }
      retried = true;
      subscriptionId = null;
      // Resend now if auth already succeeded; otherwise the OK handler resends.
      if (authState === 'accepted') sendRequest();
      else awaitingAuthToRetry = true;
    };

    const onEose = () => {
      // The relay challenged us but answered a REQ sent before auth finished:
      // ask again once authenticated, keeping the events already received.
      if (authPrivateKey && authState !== 'none' && !requestSentAuthenticated && !retried) {
        retried = true;
        socket.send(JSON.stringify(['CLOSE', subscriptionId]));
        subscriptionId = null;
        if (authState === 'accepted') sendRequest();
        else awaitingAuthToRetry = true;
        return;
      }
      finish(null);
    };

    const onOk = (eventId: string, accepted: boolean, message: string) => {
      if (eventId !== authEventId) return;
      if (!accepted) {
        finish(new RelayAuthError(`Relay rejected authentication (${message}): ${url}`));
        return;
      }
      authState = 'accepted';
      if (awaitingAuthToRetry) {
        awaitingAuthToRetry = false;
        sendRequest();
      }
    };

    const onEvent = (raw: unknown) => {
      const event = raw as Event;
      // Drop anything we did not ask for or that fails its signature check.
      if (
        typeof event !== 'object' ||
        event === null ||
        event.kind !== kind ||
        !wanted.has(event.pubkey) ||
        events.has(event.id) ||
        !verifyEvent(event)
      ) {
        return;
      }
      events.set(event.id, event);
    };

    try {
      socket = webSocketFactory(url);
    } catch (cause) {
      clearTimeout(timer);
      reject(new RelayConnectionError(`Could not open ${url}: ${String(cause)}`));
      return;
    }

    socket.onopen = () => sendRequest();
    socket.onerror = () => finish(new RelayConnectionError(`Relay connection failed: ${url}`));
    socket.onclose = () => finish(new RelayConnectionError(`Relay disconnected before EOSE: ${url}`));
    socket.onmessage = ({ data }) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return; // Ignore malformed frames, as other Nostr clients do.
      }
      if (!Array.isArray(message)) return;
      const [type, a, b, c] = message as [unknown, unknown, unknown, unknown];
      switch (type) {
        case 'AUTH':
          if (typeof a === 'string') answerChallenge(a);
          break;
        case 'OK':
          if (typeof a === 'string') onOk(a, b === true, typeof c === 'string' ? c : '');
          break;
        case 'EVENT':
          if (a === subscriptionId) onEvent(b);
          break;
        case 'EOSE':
          if (a === subscriptionId) onEose();
          break;
        case 'CLOSED':
          if (a === subscriptionId) onClosed(typeof b === 'string' ? b : '');
          break;
        default:
          break; // NOTICE and anything unknown carry nothing we act on.
      }
    };
  });
}
