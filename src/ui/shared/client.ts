/**
 * Page-side helpers for talking to the service worker.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Request, Response, StateChangedMessage, UnlockFailure, VaultState } from '../../messages.js';

export function send(request: Request): Promise<Response> {
  return chrome.runtime.sendMessage<Request, Response>(request);
}

/**
 * The vault state, kept current. Loads it once, then follows the worker's
 * `state-changed` broadcasts (unlock, lock, idle lock) and re-reads it when the
 * page becomes visible again, in case a broadcast was missed while hidden.
 * `null` while loading.
 */
export function useVaultState(): [VaultState | null, (state: VaultState) => void] {
  const [state, setState] = useState<VaultState | null>(null);
  useEffect(() => {
    const refresh = () => {
      send({ type: 'get-state' }).then((response) => {
        if (response.ok) setState(response.state);
      });
    };
    const onMessage = (message: unknown) => {
      if ((message as StateChangedMessage | null)?.type === 'state-changed') {
        setState((message as StateChangedMessage).state);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    chrome.runtime.onMessage.addListener(onMessage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return [state, setState];
}

/** At most one activity message per this interval; the idle lock is 5 minutes. */
const ACTIVITY_THROTTLE_MS = 15_000;

/**
 * Reports user input to the worker while unlocked, which resets the idle lock.
 * Only input counts as use: having the tab open, or background work, does not.
 */
export function useActivityReporting(unlocked: boolean): void {
  useEffect(() => {
    if (!unlocked) return;
    let lastSent = 0;
    const onInput = () => {
      const now = Date.now();
      if (now - lastSent < ACTIVITY_THROTTLE_MS) return;
      lastSent = now;
      void send({ type: 'activity' });
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const name of events) window.addEventListener(name, onInput, { passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, onInput);
    };
  }, [unlocked]);
}

export function describeUnlockFailure(failure: UnlockFailure): string {
  switch (failure.code) {
    case 'empty-passphrase':
      return 'Enter your Vault Key passphrase.';
    case 'wrong-passphrase':
      return 'That passphrase does not open this Vault Key.';
    case 'unsupported-rounds':
      return `This Vault Key uses ${failure.declaredRounds} bcrypt rounds; only 128 to 8192 are supported.`;
    case 'corrupt-vault-key':
      return 'The stored Vault Key is damaged. Set up the Vault again.';
    case 'no-vault':
      return 'There is no Vault Key on this browser.';
  }
}
