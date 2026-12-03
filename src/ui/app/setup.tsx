/**
 * Setup for a browser with no Vault Key: a choice between Login with QR Code
 * (`qr-scan.tsx`), Paste VaultKey and Recover VaultKey (`recover.tsx`), as on
 * Android's Get Started screen.
 *
 * Paste VaultKey follows Android's two-step flow (`ui/onboarding/SshSetupScreen.kt`):
 * 1. Paste the encrypted key. It is checked at once, without the passphrase.
 * 2. Enter the passphrase that protects it. A strength preview explains the
 *    policy as the user types; the worker re-checks everything on submit.
 */
import { useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import { describeFailure, send } from '../shared/client.js';
import { StrengthPreview, useStrengthPreview } from './passphrase-preview.js';
import { QrScanStep } from './qr-scan.js';
import { RecoverVaultKey } from './recover.js';

/**
 * Tries to empty the clipboard after a paste, as Android does. The key is
 * encrypted, so a failure is reported rather than blocking setup.
 * Clipboard writes need a user gesture; the paste itself is one.
 */
async function clearClipboard(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText('');
    return true;
  } catch {
    return false;
  }
}

function KeyStep({ onAccepted, onCancel }: { onAccepted: (container: string) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [clipboardNotice, setClipboardNotice] = useState(false);

  const submit = (event: Event) => {
    event.preventDefault();
    const result = validateImportedVaultKey(text);
    if (result.ok) {
      setText('');
      onAccepted(result.container);
    } else {
      setError(describeFailure(result.error));
    }
  };

  return (
    <form class="card" onSubmit={submit}>
      <h2>Paste VaultKey</h2>
      <p class="muted">
        Step 1 of 2. In the Vault app on your phone, copy your Vault Key, then paste it here. It stays encrypted: the
        passphrase comes next.
      </p>
      <label for="vault-key-text">Vault Key</label>
      <textarea
        id="vault-key-text"
        rows={6}
        spellcheck={false}
        autocomplete="off"
        value={text}
        onInput={(event) => {
          setText((event.target as HTMLTextAreaElement).value);
          setError(null);
        }}
        onPaste={() => {
          // Let the paste land in the field, then clear the clipboard.
          void clearClipboard().then((cleared) => setClipboardNotice(!cleared));
        }}
      />
      {clipboardNotice && <p class="muted">Vault could not clear the clipboard. Clear it yourself when you are done.</p>}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={text.trim() === ''}>
          Continue
        </button>
        <button type="button" class="secondary" onClick={onCancel}>
          Back
        </button>
      </div>
    </form>
  );
}

/** Step 2 of Paste VaultKey and of Login with QR Code, which differ only in how the key arrived. */
function PassphraseStep({
  title,
  container,
  onBack,
  onDone,
}: {
  title: string;
  container: string;
  onBack: () => void;
  onDone: (state: VaultState) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const strength = useStrengthPreview(passphrase);

  const submit = async (event: Event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await send({ type: 'import-vault-key', keyText: container, passphrase });
      if (response.ok) {
        // The page keeps the passphrase only for this call.
        setPassphrase('');
        onDone(response.state);
        return;
      }
      setError('failure' in response ? describeFailure(response.failure) : 'Setup failed. Try again.');
      // A weak passphrase stays in the field so the preview can explain it;
      // any other refusal clears it, as the unlock form does.
      if (!('failure' in response) || response.failure.code !== 'weak-passphrase') setPassphrase('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="card" onSubmit={submit}>
      <h2>{title}</h2>
      <p class="muted">Step 2 of 2. Enter the passphrase that protects your Vault Key.</p>
      <label for="setup-passphrase">Vault Key passphrase</label>
      <input
        id="setup-passphrase"
        type="password"
        autocomplete="off"
        autofocus
        value={passphrase}
        disabled={busy}
        onInput={(event) => {
          setPassphrase((event.target as HTMLInputElement).value);
          setError(null);
        }}
      />
      <StrengthPreview passphrase={passphrase} strength={strength} />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={busy || passphrase === ''}>
          {busy ? 'Opening…' : 'Log in'}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </form>
  );
}

function PasteVaultKey({ onCancel, onDone }: { onCancel: () => void; onDone: (state: VaultState) => void }) {
  // The validated key, as one line of Base64; null while on the paste step.
  // Going back discards it (and the typed passphrase, which lives in PassphraseStep).
  const [container, setContainer] = useState<string | null>(null);
  if (container === null) return <KeyStep onAccepted={setContainer} onCancel={onCancel} />;
  return <PassphraseStep title="Paste VaultKey" container={container} onBack={() => setContainer(null)} onDone={onDone} />;
}

function LoginWithQrCode({ onCancel, onDone }: { onCancel: () => void; onDone: (state: VaultState) => void }) {
  // The scanned key, checked and as one line of Base64; null while scanning.
  // Back from the passphrase returns to the scanner, which starts the camera again.
  const [container, setContainer] = useState<string | null>(null);
  if (container === null) return <QrScanStep onAccepted={setContainer} onCancel={onCancel} />;
  return <PassphraseStep title="Login with QR Code" container={container} onBack={() => setContainer(null)} onDone={onDone} />;
}

function GetStarted({ onChoose }: { onChoose: (flow: 'qr' | 'paste' | 'recover') => void }) {
  return (
    <div class="card">
      <h2>Get started</h2>
      <p class="muted">Bring the Vault Key from the Vault app on your phone to this browser.</p>
      <div class="choices">
        <button type="button" onClick={() => onChoose('qr')}>
          Login with QR Code
        </button>
        <p class="muted">Scan the VaultKey QR code that the Vault app shows, with this computer’s camera.</p>
        <button type="button" onClick={() => onChoose('paste')}>
          Paste VaultKey
        </button>
        <p class="muted">Copy your Vault Key in the Vault app and paste it here.</p>
        <button type="button" onClick={() => onChoose('recover')}>
          Recover VaultKey
        </button>
        <p class="muted">Restore it from its backup with your 8 Secret Combinations.</p>
      </div>
    </div>
  );
}

export function SetUpVault({ onDone }: { onDone: (state: VaultState) => void }) {
  const [flow, setFlow] = useState<'choose' | 'qr' | 'paste' | 'recover'>('choose');
  const back = () => setFlow('choose');
  if (flow === 'qr') return <LoginWithQrCode onCancel={back} onDone={onDone} />;
  if (flow === 'paste') return <PasteVaultKey onCancel={back} onDone={onDone} />;
  if (flow === 'recover') return <RecoverVaultKey onCancel={back} onDone={onDone} />;
  return <GetStarted onChoose={setFlow} />;
}
