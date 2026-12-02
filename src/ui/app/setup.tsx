/**
 * Setup for a browser with no Vault Key. M2 starts with Paste VaultKey;
 * Recover VaultKey and Login with QR Code join this screen later.
 *
 * Paste VaultKey follows Android's two-step flow (`ui/onboarding/SshSetupScreen.kt`):
 * 1. Paste the encrypted key. It is checked at once, without the passphrase.
 * 2. Enter the passphrase that protects it. A strength preview explains the
 *    policy as the user types; the worker re-checks everything on submit.
 */
import { useEffect, useState } from 'preact/hooks';
import type { VaultState } from '../../messages.js';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import {
  evaluatePassphrase,
  hasMinimumLength,
  MIN_PASSPHRASE_LENGTH,
  MIN_STRENGTH_SCORE,
  measurePassphrase,
  type PassphraseStrength,
} from '../../onboarding/passphrase-policy.js';
import { describeFailure, send } from '../shared/client.js';

/** Quiet period before measuring, as on Android (`STRENGTH_DEBOUNCE_MILLIS`). */
const STRENGTH_DEBOUNCE_MS = 250;

const SCORE_LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'] as const;

const SECONDS_PER = { minute: 60, hour: 3_600, day: 86_400, month: 2_629_800, year: 31_557_600 };

/**
 * Crack time in words, with Android's unit boundaries (`crackTimeOf`):
 * anything past 100 years reads as "centuries" because the figure stops meaning anything.
 */
export function describeCrackTime(seconds: number): string {
  const plural = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`;
  if (seconds < 1) return 'less than a second';
  if (seconds < SECONDS_PER.minute) return plural(Math.round(seconds), 'second');
  if (seconds < SECONDS_PER.hour) return plural(Math.round(seconds / SECONDS_PER.minute), 'minute');
  if (seconds < SECONDS_PER.day) return plural(Math.round(seconds / SECONDS_PER.hour), 'hour');
  if (seconds < SECONDS_PER.month) return plural(Math.round(seconds / SECONDS_PER.day), 'day');
  if (seconds < SECONDS_PER.year) return plural(Math.round(seconds / SECONDS_PER.month), 'month');
  if (seconds < SECONDS_PER.year * 100) return plural(Math.round(seconds / SECONDS_PER.year), 'year');
  return 'centuries';
}

/**
 * Debounced strength preview of the passphrase being typed. Skips input below
 * the length floor, which already fails and says so. The preview never
 * decides acceptance: the worker measures again on submit.
 */
function useStrengthPreview(passphrase: string): PassphraseStrength | null {
  const [strength, setStrength] = useState<PassphraseStrength | null>(null);
  useEffect(() => {
    setStrength(null);
    if (!hasMinimumLength(passphrase)) return;
    const timer = setTimeout(() => setStrength(measurePassphrase(passphrase)), STRENGTH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [passphrase]);
  return strength;
}

function Requirement({ met, children }: { met: boolean; children: string }) {
  return (
    <li class={met ? 'met' : 'unmet'}>
      <span aria-hidden="true">{met ? '✓' : '•'}</span> {children}
    </li>
  );
}

function StrengthPreview({ passphrase, strength }: { passphrase: string; strength: PassphraseStrength | null }) {
  const requirements = evaluatePassphrase(passphrase, strength);
  return (
    <div class="strength" aria-live="polite">
      <ul class="requirements">
        <Requirement met={requirements.hasMinimumLength}>{`At least ${MIN_PASSPHRASE_LENGTH} characters`}</Requirement>
        <Requirement met={requirements.hasSufficientStrength}>
          {`Rated ${SCORE_LABELS[MIN_STRENGTH_SCORE]} or better`}
        </Requirement>
      </ul>
      {strength && (
        <>
          <meter min={0} max={4} low={2} high={3} optimum={4} value={strength.score} aria-label="Passphrase strength" />
          <p class="muted">
            {SCORE_LABELS[strength.score]}. Estimated time to guess offline:{' '}
            {describeCrackTime(strength.offlineSlowHashSeconds)}.
          </p>
          {strength.warning && <p class="muted">{strength.warning}</p>}
          {strength.suggestions.map((suggestion) => (
            <p class="muted" key={suggestion}>
              {suggestion}
            </p>
          ))}
        </>
      )}
    </div>
  );
}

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

function KeyStep({ onAccepted }: { onAccepted: (container: string) => void }) {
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
      <button type="submit" disabled={text.trim() === ''}>
        Continue
      </button>
    </form>
  );
}

function PassphraseStep({
  container,
  onBack,
  onDone,
}: {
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
      <h2>Paste VaultKey</h2>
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

export function SetUpVault({ onDone }: { onDone: (state: VaultState) => void }) {
  // The validated key, as one line of Base64; null while on the paste step.
  // Going back discards it (and the typed passphrase, which lives in PassphraseStep).
  const [container, setContainer] = useState<string | null>(null);
  if (container === null) return <KeyStep onAccepted={setContainer} />;
  return <PassphraseStep container={container} onBack={() => setContainer(null)} onDone={onDone} />;
}
