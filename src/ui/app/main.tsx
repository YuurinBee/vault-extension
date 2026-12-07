/**
 * The full-tab app (`app.html`): setup when the browser has no Vault Key,
 * the lock screen, and the associated keys once unlocked.
 *
 * Each state is one phone-width screen from the Figma file (see
 * `../shared/ui.tsx`). There is no top bar: the lock state shows as the screen
 * itself, and Lock sits on the Keys screen and in Settings.
 */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { describeFailure, send, useActivityReporting, useVaultState } from '../shared/client.js';
import { Hero, Nav, PasswordField, Warning } from '../shared/ui.js';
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
    <form class="screen" onSubmit={submit}>
      {/* No Back on the lock screen: there is nowhere to go back to. */}
      <Nav />
      <Hero art="padlock" title="VaultKey Passphrase">
        Your passphrase is not stored in this browser. Enter it to unlock the vault for this session.
      </Hero>
      <div class="body">
        <PasswordField
          id="passphrase"
          label="VaultKey Passphrase"
          value={passphrase}
          disabled={busy}
          autofocus
          invalid={error !== null}
          onInput={(value) => {
            setPassphrase(value);
            setError(null);
          }}
        />
        {error && <Warning>{error}</Warning>}
        <p class="status-line">
          Vault Key <code>{fingerprint}</code>
        </p>
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={busy}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </div>
    </form>
  );
}

function App() {
  const [state, setState] = useVaultState();
  useActivityReporting(state?.status === 'unlocked');

  let screen;
  if (state === null) {
    screen = <p class="loading">Loading…</p>;
  } else if (state.status === 'no-vault') {
    screen = <SetUpVault onDone={setState} />;
  } else if (state.status === 'locked') {
    screen = <UnlockForm fingerprint={state.fingerprint} onUnlocked={setState} />;
  } else {
    screen = <Keys fingerprint={state.fingerprint} setState={setState} />;
  }
  return (
    <>
      <a class="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main">{screen}</main>
    </>
  );
}

render(<App />, document.getElementById('root')!);
