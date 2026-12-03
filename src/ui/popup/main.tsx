/**
 * Toolbar popup (`popup.html`): lock state, open the app tab, lock now, and,
 * while unlocked, copy a key's public key (plan, "Architecture").
 * Unlocking happens in the app tab only, so the passphrase is never typed into
 * the popup, which closes as soon as it loses focus. Only public keys are
 * copied here; exports need the app tab's passphrase step.
 */
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { KeySummary } from '../../messages.js';
import { send, useActivityReporting, useVaultState } from '../shared/client.js';

function PublicKeys({ fingerprint }: { fingerprint: string }) {
  const [keys, setKeys] = useState<KeySummary[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  useEffect(() => {
    void send({ type: 'list-keys' }).then((response) => {
      if (response.ok && 'keyList' in response) setKeys([...response.keyList.keys].reverse());
    });
  }, [fingerprint]);
  if (keys === null || keys.length === 0) return null;
  return (
    <ul class="popup-keys">
      {keys.map((key) => (
        <li key={key.createdAt}>
          <span class="popup-key-name">{key.keyName?.trim() || String(key.createdAt)}</span>
          {key.publicKey !== null && (
            <button
              type="button"
              class="secondary"
              aria-label={`Copy public key of ${key.keyName?.trim() || key.createdAt}`}
              onClick={async () => {
                await navigator.clipboard.writeText(key.publicKey!);
                setCopied(key.createdAt);
              }}
            >
              {copied === key.createdAt ? 'Copied' : 'Copy public key'}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const STATUS_TEXT = { 'no-vault': 'No Vault Key yet', locked: 'Locked', unlocked: 'Unlocked' } as const;

function Popup() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');
  if (state === null) return <p class="muted">Loading…</p>;

  return (
    <section>
      <p class="status" data-status={state.status}>
        {STATUS_TEXT[state.status]}
      </p>
      <div class="actions">
        <button
          type="button"
          onClick={async () => {
            await chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
            window.close();
          }}
        >
          Open Vault
        </button>
        {state.status === 'unlocked' && (
          <button
            type="button"
            class="secondary"
            onClick={async () => {
              const response = await send({ type: 'lock' });
              if (response.ok) setState(response.state);
            }}
          >
            Lock
          </button>
        )}
      </div>
      {state.status === 'unlocked' && <PublicKeys fingerprint={state.fingerprint} />}
    </section>
  );
}

render(<Popup />, document.getElementById('root')!);
