/**
 * Setup for a browser with no Vault Key: a choice between Recover VaultKey
 * (`recover.tsx`), Login with VaultKey (paste) and Login with QR Code
 * (`qr-scan.tsx`), as on Android's Get Started screen and the Figma
 * "Initial Login" frame. The extension cannot create a VaultKey, so that
 * choice is not offered.
 *
 * Login with VaultKey follows Android's two-step flow (`ui/onboarding/SshSetupScreen.kt`):
 * 1. Paste the encrypted key. It is checked at once, without the passphrase.
 * 2. Enter the passphrase that protects it. A strength preview explains the
 *    policy as the user types; the worker re-checks everything on submit.
 */
import { useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import { clearClipboard, describeFailure, send } from '../shared/client.js';
import { Copyright, Hero, Nav, PasswordField, Warning } from '../shared/ui.js';
import { StrengthPreview, useStrengthPreview } from './passphrase-preview.js';
import { QrScanStep } from './qr-scan.js';
import { RecoverVaultKey } from './recover.js';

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
    <form class="screen" onSubmit={submit}>
      <Nav onBack={onCancel} />
      <Hero art="clipboard" title="Login with VaultKey">
        Copy your VaultKey in the Vault app on your phone, then paste it below. It stays encrypted: the passphrase comes next.
      </Hero>
      <div class="body">
        <div class="field">
          <label for="vault-key-text">VaultKey</label>
          <textarea
            id="vault-key-text"
            rows={6}
            spellcheck={false}
            autocomplete="off"
            value={text}
            aria-invalid={error !== null ? 'true' : undefined}
            onInput={(event) => {
              setText((event.target as HTMLTextAreaElement).value);
              setError(null);
            }}
            onPaste={() => {
              // Let the paste land in the field, then clear the clipboard.
              void clearClipboard().then((cleared) => setClipboardNotice(!cleared));
            }}
          />
        </div>
        {clipboardNotice && <p class="notice">Vault could not clear the clipboard. Clear it yourself when you are done.</p>}
        {error && <Warning>{error}</Warning>}
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={text.trim() === ''}>
          Continue
        </button>
      </div>
    </form>
  );
}

/** Step 2 of Login with VaultKey and of Login with QR Code, which differ only in how the key arrived. */
function PassphraseStep({ container, onBack, onDone }: { container: string; onBack: () => void; onDone: (state: VaultState) => void }) {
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
    <form class="screen" onSubmit={submit}>
      <Nav onBack={onBack} backDisabled={busy} />
      <Hero art="lockarrow" title="Enter Passphrase">
        Enter the passphrase that protects your VaultKey.
      </Hero>
      <div class="body">
        <PasswordField
          id="setup-passphrase"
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
        <StrengthPreview passphrase={passphrase} strength={strength} />
        {error && <Warning>{error}</Warning>}
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={busy || passphrase === ''}>
          {busy ? 'Opening…' : 'Login'}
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
  return <PassphraseStep container={container} onBack={() => setContainer(null)} onDone={onDone} />;
}

function LoginWithQrCode({
  onCancel,
  onPasteInstead,
  onDone,
}: {
  onCancel: () => void;
  onPasteInstead: () => void;
  onDone: (state: VaultState) => void;
}) {
  // The scanned key, checked and as one line of Base64; null while scanning.
  // Back from the passphrase returns to the scanner, which starts the camera again.
  const [container, setContainer] = useState<string | null>(null);
  if (container === null) return <QrScanStep onAccepted={setContainer} onCancel={onCancel} onPasteInstead={onPasteInstead} />;
  return <PassphraseStep container={container} onBack={() => setContainer(null)} onDone={onDone} />;
}

function GetStarted({ onChoose }: { onChoose: (flow: 'qr' | 'paste' | 'recover') => void }) {
  return (
    <div class="screen">
      <img class="brand-mark" src="vault-mark.svg" alt="" />
      <h1 class="brand-title" translate={false}>
        Vault by ZenTen
      </h1>
      <p class="brand-sub">Self-Custody SSH Key Manager</p>
      <div class="choices">
        <button type="button" class="choice" onClick={() => onChoose('recover')}>
          Recover VaultKey
        </button>
        <button type="button" class="choice" onClick={() => onChoose('paste')}>
          Login with VaultKey
        </button>
        <button type="button" class="choice" onClick={() => onChoose('qr')}>
          Login with QR Code
        </button>
      </div>
      <div class="bottom">
        <Copyright />
      </div>
    </div>
  );
}

export function SetUpVault({ onDone }: { onDone: (state: VaultState) => void }) {
  const [flow, setFlow] = useState<'choose' | 'qr' | 'paste' | 'recover'>('choose');
  const back = () => setFlow('choose');
  if (flow === 'qr') return <LoginWithQrCode onCancel={back} onPasteInstead={() => setFlow('paste')} onDone={onDone} />;
  if (flow === 'paste') return <PasteVaultKey onCancel={back} onDone={onDone} />;
  if (flow === 'recover') return <RecoverVaultKey onCancel={back} onDone={onDone} />;
  return <GetStarted onChoose={setFlow} />;
}
