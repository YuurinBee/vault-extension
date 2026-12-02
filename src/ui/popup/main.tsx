/**
 * Toolbar popup (`popup.html`): lock state, open the app tab, lock now.
 * Unlocking happens in the app tab only, so the passphrase is never typed into
 * the popup, which closes as soon as it loses focus.
 */
import { render } from 'preact';
import { send, useActivityReporting, useVaultState } from '../shared/client.js';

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
    </section>
  );
}

render(<Popup />, document.getElementById('root')!);
