/**
 * A scripted fake Nostr relay for protocol tests: every frame the client sends
 * is handed to a script that plays the relay and can push frames back.
 */
import type { WebSocketLike } from '../../src/nostr/relay-fetch.js';

export type Script = (relay: FakeRelay, message: unknown[]) => void;

/** A fake socket that hands every client frame to a script playing the relay. */
export class FakeRelay implements WebSocketLike {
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
