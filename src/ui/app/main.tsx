/**
 * The full-tab app (`app.html`). M1 covers the lock screen and the unlocked
 * shell; onboarding (M2) and keys (M3) build on it.
 */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { describeUnlockFailure, send, useActivityReporting, useVaultState } from '../shared/client.js';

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
        setError('failure' in response ? describeUnlockFailure(response.failure) : 'Unlocking failed. Try again.');
      }
    } finally {
      // The page keeps the passphrase only for the unlock call (plan,
      // "Architecture"), so clear the field whatever the outcome.
      setPassphrase('');
      setBusy(false);
    }
  };

  return (
    <form class="card" onSubmit={submit}>
      <h2>Unlock</h2>
      <p class="muted">
        Vault Key <code>{fingerprint}</code>
      </p>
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

function App() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');

  if (state === null) return <p class="muted">Loading…</p>;
  switch (state.status) {
    case 'no-vault':
      return (
        <section class="card">
          <h2>No Vault Key on this browser</h2>
          <p class="muted">Setting up a Vault Key (paste, recover or QR login) is not available in this build yet.</p>
        </section>
      );
    case 'locked':
      return <UnlockForm fingerprint={state.fingerprint} onUnlocked={setState} />;
    case 'unlocked':
      return (
        <section class="card">
          <h2>Unlocked</h2>
          <p class="muted">
            Vault Key <code>{state.fingerprint}</code>
          </p>
          <p class="muted">Locks after 5 minutes without use, and when the browser closes.</p>
          <button
            type="button"
            onClick={async () => {
              const response = await send({ type: 'lock' });
              if (response.ok) setState(response.state);
            }}
          >
            Lock
          </button>
        </section>
      );
  }
}

render(<App />, document.getElementById('root')!);
