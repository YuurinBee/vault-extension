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
  if (keys === null) return null;
  if (keys.length === 0) return <p class="muted small">No keys yet. Create one in Vault.</p>;
  return (
    <ul class="pop-keys">
      {keys.map((key) => {
        const name = key.keyName?.trim() || String(key.createdAt);
        return (
          <li key={key.createdAt}>
            <span class="pop-key-name">{name}</span>
            {key.publicKey !== null && (
              <button
                type="button"
                class="secondary small"
                aria-live="polite"
                aria-label={`Copy public key of ${name}`}
                onClick={async () => {
                  await navigator.clipboard.writeText(key.publicKey!);
                  setCopied(key.createdAt);
                }}
              >
                {copied === key.createdAt ? 'Copied' : 'Copy public key'}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const STATUS = {
  'no-vault': { text: 'Not set up', tone: 'idle' },
  locked: { text: 'Locked', tone: 'idle' },
  unlocked: { text: 'Unlocked', tone: 'ok' },
} as const;

/** What the single main button says and does, by state. Unlocking happens in the app tab only. */
const OPEN_LABEL = { 'no-vault': 'Set up Vault', locked: 'Unlock in Vault', unlocked: 'Open Vault' } as const;

function Popup() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');
  if (state === null) return <p class="pop muted">Loading…</p>;
  const status = STATUS[state.status];

  return (
    <section class="pop">
      <div class="pop-head">
        <h1 class="brand" translate={false}>
          ZenTen <span>Vault</span>
        </h1>
        <span class="status" data-tone={status.tone} data-status={state.status}>
          {status.text}
        </span>
      </div>
      {state.status === 'unlocked' && <PublicKeys fingerprint={state.fingerprint} />}
      <div class="pop-actions">
        <button
          type="button"
          onClick={async () => {
            await chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
            window.close();
          }}
        >
          {OPEN_LABEL[state.status]}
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
    </section>
  );
}

render(<Popup />, document.getElementById('root')!);
