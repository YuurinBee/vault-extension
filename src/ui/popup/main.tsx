/**
 * Toolbar popup (`popup.html`): lock state, open the app in a tab or the side
 * panel, lock now, and, while unlocked, copy a key's public key (plan,
 * "Architecture"). Unlocking happens in the app (tab or side panel) only, so
 * the passphrase is never typed into the popup, which closes as soon as it
 * loses focus. Only public keys are
 * copied here; exports need the app tab's passphrase step.
 *
 * It uses the same parts as the app (key cards, buttons, illustrations) at
 * 400px wide; see docs/design.md.
 */
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { KeySummary } from '../../messages.js';
import { formatKeyCreatedAt } from '../../keys/export-text.js';
import { send, useActivityReporting, useVaultState } from '../shared/client.js';
import { currentWindowId, openAppTab, openSidePanel } from '../shared/surface.js';
import { CheckCircleIcon, CopyIcon, Illustration, PersonIcon, SidePanelIcon } from '../shared/ui.js';

/** The creation ID in groups of four, as on the app's key card. */
const formatKeyId = (createdAt: number) => String(createdAt).match(/.{1,4}/g)!.join(' ');

function PublicKeys({ fingerprint }: { fingerprint: string }) {
  const [keys, setKeys] = useState<KeySummary[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  useEffect(() => {
    void send({ type: 'list-keys' }).then((response) => {
      if (response.ok && 'keyList' in response) setKeys([...response.keyList.keys].reverse());
    });
  }, [fingerprint]);
  if (keys === null) return null;
  if (keys.length === 0) return <p class="pop-hero">No keys yet. Create one in Vault.</p>;
  return (
    <ul class="pop-keys">
      {keys.map((key) => {
        const name = key.keyName?.trim() || String(key.createdAt);
        return (
          <li key={key.createdAt} class="key-card">
            <span class="key-name">
              <PersonIcon />
              {name}
            </span>
            <span class="key-id" translate={false}>
              {formatKeyId(key.createdAt)}
            </span>
            <span class="key-meta">Created on {formatKeyCreatedAt(key.createdAt)}</span>
            {key.publicKey !== null &&
              (copied === key.createdAt ? (
                <span class="copied" aria-live="polite">
                  <CheckCircleIcon size={14} />
                  Copied
                </span>
              ) : (
                <button
                  type="button"
                  class="chip-btn"
                  aria-label={`Copy public key of ${name}`}
                  onClick={async () => {
                    await navigator.clipboard.writeText(key.publicKey!);
                    setCopied(key.createdAt);
                  }}
                >
                  <CopyIcon />
                  Copy Public Key
                </button>
              ))}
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

/** What the main button says and does, by state. Unlocking happens in the app only. */
const OPEN_LABEL = { 'no-vault': 'Set up Vault', locked: 'Unlock in Vault', unlocked: 'Open Vault' } as const;

function Popup() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');
  // Looked up early: the side panel must open within the click's user gesture.
  const [windowId, setWindowId] = useState<number | null>(null);
  useEffect(() => {
    void currentWindowId().then(setWindowId);
  }, []);
  if (state === null) return <p class="pop loading">Loading…</p>;
  const status = STATUS[state.status];

  return (
    <section class="pop">
      <div class="pop-head">
        <img src="vault-mark.svg" alt="" />
        <h1 class="pop-brand" translate={false}>
          Vault by ZenTen
        </h1>
        <span class="chip" data-tone={status.tone} data-status={state.status}>
          {status.text}
        </span>
      </div>
      {state.status === 'unlocked' ? (
        <PublicKeys fingerprint={state.fingerprint} />
      ) : (
        <div class="pop-hero">
          <Illustration name="padlock" />
          <p>{state.status === 'locked' ? 'Unlock in Vault to see and copy your keys.' : 'Set up Vault in a tab or the side panel to get started.'}</p>
        </div>
      )}
      <div class="pop-actions">
        {state.status === 'unlocked' && (
          <button
            type="button"
            class="btn dark"
            onClick={async () => {
              const response = await send({ type: 'lock' });
              if (response.ok) setState(response.state);
            }}
          >
            Lock
          </button>
        )}
        <button
          type="button"
          class="btn"
          onClick={async () => {
            await openAppTab();
            window.close();
          }}
        >
          {OPEN_LABEL[state.status]}
        </button>
      </div>
      {windowId !== null && (
        <button
          type="button"
          class="surface-btn pop-panel"
          onClick={() => {
            openSidePanel(windowId).then(
              () => window.close(),
              () => console.error('Could not open the side panel'),
            );
          }}
        >
          <SidePanelIcon />
          Open in Side Panel
        </button>
      )}
    </section>
  );
}

render(<Popup />, document.getElementById('root')!);
