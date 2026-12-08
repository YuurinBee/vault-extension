/**
 * Setup for a browser with no Vault Key: a choice between Recover VaultKey
 * (`recover.tsx`), Login with VaultKey (paste) and Login with QR Code
 * (`qr-scan.tsx`), as on Android's Get Started screen and the Figma
 * "Initial Login" frame. The extension cannot create a VaultKey, so that
 * choice is not offered.
 *
 * Login with VaultKey follows Android's two-step flow (`ui/onboarding/SshSetupScreen.kt`):
 * 1. Paste the encrypted key with the Paste VaultKey button (or Ctrl+V). It is
 *    checked at once, without the passphrase.
 * 2. Enter the passphrase that protects it. A strength preview explains the
 *    policy as the user types; the worker re-checks everything on submit.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import { clearClipboard, describeFailure, send } from '../shared/client.js';
import { Copyright, Hero, Nav, PasswordField, Warning } from '../shared/ui.js';
import { StrengthPreview, useStrengthPreview } from './passphrase-preview.js';
import { QrScanStep } from './qr-scan.js';
import { RecoverVaultKey } from './recover.js';

/**
 * Android's progress line for the two setup steps (`SetupProgress` in
 * `SshSetupScreen.kt`): "STEP 1 OF 2" over a bar in two parts, the parts done
 * so far lit. The label is written in normal case and shown in capitals by the
 * stylesheet, so screen readers say "Step 1 of 2" rather than spelling it out.
 */
function StepProgress({ step, of }: { step: number; of: number }) {
  return (
    <div class="steps">
      <p class="steps-label">
        Step {step} of {of}
      </p>
      <div class="steps-bar" aria-hidden="true">
        {Array.from({ length: of }, (_, index) => (
          <span class={index < step ? 'on' : undefined} />
        ))}
      </div>
    </div>
  );
}

/** The paste shortcut on this computer, for the message shown when the button cannot read the clipboard. */
function pasteShortcut(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';
}

/**
 * Step 1 of Login with VaultKey, laid out as on Android (`SshSetupScreen.kt`):
 * no text box, only a Paste VaultKey button at the bottom that takes the key
 * from the clipboard.
 *
 * The extension has no `clipboardRead` permission (its install warning is wrong
 * for this product; see plan, Decisions), so the button uses
 * `navigator.clipboard.readText()`, which Chrome lets the user allow once.
 * Where Chrome refuses without asking (the side panel can), the message says to
 * press Ctrl+V instead: a paste from the keyboard needs no permission, and it
 * works on this screen at any time.
 *
 * Either way the page then does what Android does: it tries to clear the
 * clipboard, checks the text, and moves on to the passphrase.
 */
function KeyStep({
  onAccepted,
  onCancel,
}: {
  onAccepted: (container: string, clipboardCleared: boolean) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [clipboardNotice, setClipboardNotice] = useState(false);
  const [reading, setReading] = useState(false);

  // Shared by the button and the keyboard. Like Android, the clipboard is
  // cleared before the check, so a refused paste is not left on it either.
  const accept = async (text: string) => {
    setError(null);
    const cleared = await clearClipboard();
    const result = validateImportedVaultKey(text);
    if (result.ok) {
      onAccepted(result.container, cleared);
      return;
    }
    setClipboardNotice(!cleared);
    setError(
      result.error.code === 'empty-key'
        ? 'The clipboard is empty. Copy your VaultKey and try again.'
        : describeFailure(result.error),
    );
  };

  // The paste listener below is added once, so it calls the latest `accept`
  // through this ref rather than the one from the first render.
  const latestAccept = useRef(accept);
  latestAccept.current = accept;
  useEffect(() => {
    // Ctrl+V (or ⌘V) anywhere on this screen. The browser hands the pasted
    // text to the page with the event, so no permission is involved.
    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      void latestAccept.current(event.clipboardData?.getData('text') ?? '');
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const pasteFromButton = async () => {
    setReading(true);
    try {
      let text: string;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        // The user blocked it, or Chrome could not ask (the side panel can do this).
        setError(`Vault could not read the clipboard. Allow it when Chrome asks, or press ${pasteShortcut()} to paste.`);
        return;
      }
      await accept(text);
    } finally {
      setReading(false);
    }
  };

  return (
    <div class="screen">
      <Nav title="VaultKey" onBack={onCancel} />
      <StepProgress step={1} of={2} />
      <p class="lead step-lead">Copy your VaultKey, then paste it from your clipboard.</p>
      {clipboardNotice && (
        <div class="body">
          <p class="notice">Vault could not clear the clipboard. Clear it yourself when you are done.</p>
        </div>
      )}
      {/* Errors sit just above the button, as on Android and in the Figma frames. */}
      <div class="bottom">
        {error && (
          <div class="bottom-warn">
            <Warning>{error}</Warning>
          </div>
        )}
        <button type="button" class="btn" disabled={reading} onClick={() => void pasteFromButton()}>
          Paste VaultKey
        </button>
      </div>
    </div>
  );
}

/** Step 2 of Login with VaultKey and of Login with QR Code, which differ only in how the key arrived. */
function PassphraseStep({
  container,
  clipboardNotCleared = false,
  onBack,
  onDone,
}: {
  container: string;
  /** True when step 1 could not empty the clipboard after the paste. */
  clipboardNotCleared?: boolean;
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
        {clipboardNotCleared && <p class="notice">Vault could not clear the clipboard. Clear it yourself when you are done.</p>}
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
  // Whether step 1 managed to empty the clipboard; if not, step 2 says so.
  const [clipboardCleared, setClipboardCleared] = useState(true);
  if (container === null) {
    return (
      <KeyStep
        onAccepted={(key, cleared) => {
          setClipboardCleared(cleared);
          setContainer(key);
        }}
        onCancel={onCancel}
      />
    );
  }
  return (
    <PassphraseStep
      container={container}
      clipboardNotCleared={!clipboardCleared}
      onBack={() => setContainer(null)}
      onDone={onDone}
    />
  );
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
