/**
 * The app: setup when the browser has no Vault Key, the lock screen, and the
 * associated keys once unlocked. It runs in a full tab (`app.html`) and in
 * Chrome's side panel (`sidepanel.html`); a small control above the screen
 * moves it from one to the other (`../shared/surface.ts`).
 *
 * Each state is one phone-width screen from the Figma file (see
 * `../shared/ui.tsx`). There is no top bar: the lock state shows as the screen
 * itself, and Lock sits on the Keys screen and in Settings.
 */
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { describeFailure, send, useActivityReporting, useVaultState } from '../shared/client.js';
import { isSidePanel, openAppTab, openSidePanel } from '../shared/surface.js';
import { Hero, Nav, PasswordField, SidePanelIcon, TabIcon, Warning } from '../shared/ui.js';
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

/**
 * Moves the app between the side panel and a tab. Moving closes the page it
 * came from, so the app is not open twice in the same window. The vault
 * session lives in the worker, so it carries over; only an unfinished form
 * on the current screen is lost.
 */
function SurfaceSwitch() {
  const panel = isSidePanel();
  // The tab this page is in, looked up early: the side panel must be opened
  // within the click's user gesture, with no lookup awaited first.
  const [tab, setTab] = useState<{ id: number; windowId: number } | null>(null);
  useEffect(() => {
    if (panel) return;
    void chrome.tabs.getCurrent().then((current) => {
      if (current?.id !== undefined) setTab({ id: current.id, windowId: current.windowId });
    });
  }, [panel]);

  if (panel) {
    return (
      <div class="surface-bar">
        <button
          type="button"
          class="surface-btn"
          onClick={async () => {
            await openAppTab();
            // Closes the side panel.
            window.close();
          }}
        >
          <TabIcon />
          Open in Tab
        </button>
      </div>
    );
  }
  if (tab === null) return null;
  return (
    <div class="surface-bar">
      <button
        type="button"
        class="surface-btn"
        onClick={() => {
          openSidePanel(tab.windowId).then(
            () => chrome.tabs.remove(tab.id),
            // Chrome refused (e.g. no side panel support); stay in the tab.
            () => console.error('Could not open the side panel'),
          );
        }}
      >
        <SidePanelIcon />
        Open in Side Panel
      </button>
    </div>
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
      <SurfaceSwitch />
      <main id="main">{screen}</main>
    </>
  );
}

render(<App />, document.getElementById('root')!);
