/**
 * Publishing one signed event to one Nostr relay, with NIP-42 auth.
 *
 * Mirrors `NostrRelayService.publishToRelay` in `vault-kotlin`:
 * - one connection for every attempt, so an `OK` that arrives late (for
 *   example after auth) is not lost;
 * - up to `MAX_PUBLISH_ATTEMPTS` sends of the same event, each waiting up to
 *   the attempt timeout for the relay's `OK`;
 * - accepted when the relay answers `OK true`, or `OK false` with an
 *   "already exists" message naming this event's ID (an idempotent duplicate,
 *   Android's `isIdempotentDuplicate`);
 * - when the relay asks for auth (an `AUTH` challenge, or `OK false
 *   auth-required:`), we answer with a signed kind-22242 event, wait for its
 *   `OK`, and send the event again on the same connection;
 * - a rejected AUTH fails at once.
 *
 * One difference: Android's Nostr library reconnects a dropped connection
 * between attempts; this module reports the drop as a failure. The backup
 * run records the relay as pending and retries it later, as it does for any
 * failure, so the end result is the same.
 *
 * The raw WebSocket is used for the same reasons as in `relay-fetch.ts`.
 */
import { finalizeEvent, verifyEvent, type Event } from 'nostr-tools/pure';
import { makeAuthEvent } from 'nostr-tools/nip42';
import {
  DEFAULT_RELAY_TIMEOUT_MS,
  RelayAuthError,
  RelayConnectionError,
  RelayTimeoutError,
  type WebSocketFactory,
  type WebSocketLike,
} from './relay-fetch.js';

/** Android's `MAX_ATTEMPTS`. */
export const MAX_PUBLISH_ATTEMPTS = 3;
/** Android's `RETRY_DELAY_MILLIS`, used before resending after a plain rejection. */
export const PUBLISH_RETRY_DELAY_MS = 250;

/** The relay answered `OK false` on every attempt, for a reason other than auth. */
export class RelayRejectedError extends Error {
  override name = 'RelayRejectedError';
}

export interface RelayPublishOptions {
  url: string;
  event: Event;
  /** Signs NIP-42 challenges. Never sent to the relay. */
  authPrivateKey?: Uint8Array;
  /** Per attempt, as on Android. */
  timeoutMs?: number;
  maxAttempts?: number;
  webSocketFactory?: WebSocketFactory;
}

const OPEN = 1;

function isAuthRequired(message: string): boolean {
  return message.trim().toLowerCase().startsWith('auth-required:');
}

/**
 * `OK false` that still means the relay holds this exact event. Android
 * requires "already exists" and the event ID as a whole hex word, so a
 * message about some other event never counts.
 */
export function isIdempotentDuplicate(eventId: string, message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized.includes('already exists')) return false;
  return new RegExp(`(?<![0-9a-f])${eventId.toLowerCase()}(?![0-9a-f])`).test(normalized);
}

/** Resolves once the relay holds the event; rejects with a typed error otherwise. */
export function publishEventToRelay(options: RelayPublishOptions): Promise<void> {
  const {
    url,
    event,
    authPrivateKey,
    timeoutMs = DEFAULT_RELAY_TIMEOUT_MS,
    maxAttempts = MAX_PUBLISH_ATTEMPTS,
    webSocketFactory = (target) => new WebSocket(target) as unknown as WebSocketLike,
  } = options;
  // Android refuses to publish an invalid event before touching the network.
  // nostr-tools' verifyEvent caches its verdict on the object under a symbol,
  // and a spread copy (`{ ...event, content }`) carries that cached `true`
  // along, so verify a fresh JSON copy instead: exactly the fields the relay
  // will receive, with no cache.
  if (!verifyEvent(JSON.parse(JSON.stringify(event)) as Event)) {
    return Promise.reject(new Error('Refusing to publish an invalid Nostr event'));
  }
  if (!/^[0-9a-f]{64}$/.test(event.id)) return Promise.reject(new Error('Event ID is not 32-byte hex'));

  return new Promise<void>((resolve, reject) => {
    let socket: WebSocketLike;
    let settled = false;
    let attempts = 0;
    let attemptTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // AUTH bookkeeping, as in relay-fetch.ts.
    let authEventId: string | null = null;
    let authState: 'none' | 'pending' | 'accepted' = 'none';
    // Set when the relay refused the event with auth-required; the event is
    // sent again once our AUTH is accepted.
    let resendAfterAuth = false;
    let lastRejection = '';

    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(attemptTimer);
      clearTimeout(retryTimer);
      try {
        socket.close();
      } catch {
        // Closing a socket that already failed is not an error worth reporting.
      }
      if (error) reject(error);
      else resolve();
    };

    /** Runs out of attempts with the most specific reason known. */
    const giveUp = (fallback: Error) => {
      finish(lastRejection ? new RelayRejectedError(`Relay rejected the event (${lastRejection}): ${url}`) : fallback);
    };

    const send = () => {
      if (settled) return;
      if (attempts >= maxAttempts) {
        giveUp(new RelayTimeoutError(`Timed out waiting for relay acknowledgement: ${url}`));
        return;
      }
      attempts++;
      clearTimeout(attemptTimer);
      // The timer covers waiting for auth too, so a relay that never answers
      // its own challenge cannot hold the run open.
      attemptTimer = setTimeout(() => {
        if (resendAfterAuth) {
          finish(new RelayTimeoutError(`Timed out waiting for relay authentication: ${url}`));
        } else {
          send();
        }
      }, timeoutMs);
      if (socket.readyState === OPEN) socket.send(JSON.stringify(['EVENT', event]));
    };

    const answerChallenge = (challenge: string) => {
      if (!authPrivateKey || authState !== 'none') return;
      const authEvent = finalizeEvent(makeAuthEvent(url, challenge), authPrivateKey);
      authEventId = authEvent.id;
      authState = 'pending';
      socket.send(JSON.stringify(['AUTH', authEvent]));
    };

    const onAuthOk = (accepted: boolean, message: string) => {
      if (!accepted) {
        finish(new RelayAuthError(`Relay rejected authentication (${message}): ${url}`));
        return;
      }
      authState = 'accepted';
      if (resendAfterAuth) {
        resendAfterAuth = false;
        send();
      }
    };

    const onEventOk = (accepted: boolean, message: string) => {
      if (accepted || isIdempotentDuplicate(event.id, message)) {
        finish(null);
        return;
      }
      if (isAuthRequired(message)) {
        if (!authPrivateKey) {
          finish(new RelayAuthError(`Relay requires authentication: ${url}`));
          return;
        }
        if (authState === 'accepted') {
          // Authenticated already and still refused: retry like any rejection.
          lastRejection = message;
          retryTimer = setTimeout(send, PUBLISH_RETRY_DELAY_MS);
          return;
        }
        // The challenge may not have arrived yet; the AUTH OK handler resends.
        resendAfterAuth = true;
        return;
      }
      lastRejection = message;
      clearTimeout(attemptTimer);
      retryTimer = setTimeout(send, PUBLISH_RETRY_DELAY_MS);
    };

    try {
      socket = webSocketFactory(url);
    } catch (cause) {
      reject(new RelayConnectionError(`Could not open ${url}: ${String(cause)}`));
      return;
    }

    socket.onopen = () => send();
    socket.onerror = () => finish(new RelayConnectionError(`Relay connection failed: ${url}`));
    socket.onclose = () => finish(new RelayConnectionError(`Relay disconnected before acknowledging: ${url}`));
    socket.onmessage = ({ data }) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return; // Ignore malformed frames.
      }
      if (!Array.isArray(message)) return;
      const [type, a, b, c] = message as [unknown, unknown, unknown, unknown];
      if (type === 'AUTH' && typeof a === 'string') {
        answerChallenge(a);
      } else if (type === 'OK' && typeof a === 'string') {
        const accepted = b === true;
        const text = typeof c === 'string' ? c : '';
        if (a === authEventId) onAuthOk(accepted, text);
        else if (a === event.id) onEventOk(accepted, text);
      }
      // NOTICE and anything unknown carry nothing we act on.
    };
  });
}
