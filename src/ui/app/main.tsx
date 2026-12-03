/**
 * The full-tab app (`app.html`): setup when the browser has no Vault Key,
 * the lock screen, and the associated keys once unlocked.
 */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { describeFailure, send, useActivityReporting, useVaultState } from '../shared/client.js';
import { Keys } from './keys.js';
import { SetUpVault } from './setup.js';

function UnlockForm({ fingerprint, onUnlocked }: { fingerprint: string; onUnlocked: (state: VaultState) => void }) {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await send({ type: 'unlock', passphrase });
      if (response.ok) {
        onUnlocked(response.state);
      } else {
        setError('failure' in response ? describeFailure(response.failure) : 'Unlocking failed. Try again.');
      }
    } finally {
      // The page keeps the passphrase only for the unlock call (plan,
      // "Architecture"), so clear the field whatever the outcome.
      setPassphrase('');
      setBusy(false);
    }
  };

  return (
    <form class="panel" onSubmit={submit}>
      <header>
        <h2>Unlock</h2>
        <p class="muted">
          Vault Key <code>{fingerprint}</code>
        </p>
      </header>
      <div class="field">
        <label for="passphrase">Vault Key passphrase</label>
        <input
          id="passphrase"
          type="password"
          autocomplete="off"
          autofocus
          value={passphrase}
          disabled={busy}
          onInput={(event) => setPassphrase((event.target as HTMLInputElement).value)}
        />
      </div>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? 'Unlocking…' : 'Unlock'}
      </button>
    </form>
  );
}

const STATUS = {
  'no-vault': { text: 'Not set up', tone: 'idle' },
  locked: { text: 'Locked', tone: 'idle' },
  unlocked: { text: 'Unlocked', tone: 'ok' },
} as const;

/** The persistent top bar: name, lock state, and Lock while unlocked. */
function TopBar({ state, setState }: { state: VaultState | null; setState: (state: VaultState) => void }) {
  const status = state === null ? null : STATUS[state.status];
  return (
    <header class="topbar">
      <div class="topbar-inner">
        <h1 class="brand" translate={false}>
          ZenTen <span>Vault</span>
        </h1>
        {state !== null && status !== null && (
          <div class="topbar-end">
            <span class="status" data-tone={status.tone}>
              {status.text}
            </span>
            {state.status === 'unlocked' && (
              <button
                type="button"
                class="secondary small"
                onClick={async () => {
                  const response = await send({ type: 'lock' });
                  if (response.ok) setState(response.state);
                }}
              >
                Lock
              </button>
            )}
          </div>
        )}
      </div>
    </header>
  );
}

function App() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');

  let screen;
  let width = 'narrow';
  if (state === null) {
    screen = <p class="muted">Loading…</p>;
  } else if (state.status === 'no-vault') {
    screen = <SetUpVault onDone={setState} />;
  } else if (state.status === 'locked') {
    screen = <UnlockForm fingerprint={state.fingerprint} onUnlocked={setState} />;
  } else {
    screen = <Keys fingerprint={state.fingerprint} setState={setState} />;
    width = 'wide';
  }
  return (
    <>
      <a class="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar state={state} setState={setState} />
      <main id="main" class={`page ${width}`}>
        {screen}
      </main>
    </>
  );
}

render(<App />, document.getElementById('root')!);
