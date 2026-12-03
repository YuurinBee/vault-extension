/**
 * Recover VaultKey, in Android's two steps (`RecoverVaultKeyScreens.kt`):
 * 1. The 24 Secret Combination values, shown as 8 rows of 3 like the ones the
 *    user wrote down. Continue checks every value is 1–2048 and that the 24
 *    pass the BIP-39 checksum, before anything leaves the page.
 * 2. The passphrase, with the strength preview. Recover sends both to the
 *    worker, which checks everything again, reads the backups and unlocks.
 *
 * The values stay in this component's memory while moving between the two
 * steps, so Back keeps them, and are dropped on success or when the user
 * leaves Recover.
 */
import { useRef, useState } from 'preact/hooks';
import { mnemonicFromSecretCombinations } from '../../backup/identities.js';
import { SECRET_COMBINATION_COUNT, type VaultState } from '../../messages.js';
import { describeFailure, send } from '../shared/client.js';
import { StrengthPreview, useStrengthPreview } from './passphrase-preview.js';

const MAX_VALUE = 2048;
const PER_ROW = 3;
const ROWS = Array.from({ length: SECRET_COMBINATION_COUNT / PER_ROW }, (_, row) => row);

/** A complete value: a whole number from 1 to 2048 written without extra characters. */
function isValidValue(text: string): boolean {
  return /^\d{1,4}$/.test(text) && Number(text) >= 1 && Number(text) <= MAX_VALUE;
}

/**
 * Step 1's check, as Android's `validateCombinations`: range first (with every
 * bad box marked), then the checksum. A passing checksum shows the values are
 * well formed; only the backup lookup shows they are the user's.
 */
export function checkCombinations(values: string[]): { ok: true } | { ok: false; error: string; markFields: boolean } {
  if (!values.every(isValidValue)) {
    return { ok: false, error: `Enter a number from 1 to ${MAX_VALUE} in every box.`, markFields: true };
  }
  try {
    mnemonicFromSecretCombinations(values.join(' '));
    return { ok: true };
  } catch {
    return { ok: false, error: 'These Secret Combinations are not valid. Check every value and try again.', markFields: false };
  }
}

function CombinationsStep({
  values,
  onChange,
  onContinue,
  onCancel,
}: {
  values: string[];
  onChange: (values: string[]) => void;
  onContinue: () => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [markFields, setMarkFields] = useState(false);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  const update = (index: number, text: string) => {
    // Digits only, at most four, as Android's number field allows.
    const digits = text.replace(/\D/g, '').slice(0, 4);
    const next = [...values];
    next[index] = digits;
    onChange(next);
    setError(null);
    setMarkFields(false);
    // Four digits cannot grow further, so move on, as Android does.
    if (digits.length === 4) inputs.current[index + 1]?.focus();
  };

  /** Pasting all 24 values (from a note, say) fills every box at once. */
  const paste = (index: number, event: ClipboardEvent) => {
    const numbers = (event.clipboardData?.getData('text') ?? '').match(/\d+/g) ?? [];
    if (numbers.length !== SECRET_COMBINATION_COUNT) return; // a single value pastes normally
    event.preventDefault();
    onChange(numbers.map((n) => n.slice(0, 4)));
    setError(null);
    setMarkFields(false);
    inputs.current[index]?.blur();
  };

  const submit = (event: Event) => {
    event.preventDefault();
    const result = checkCombinations(values);
    if (result.ok) {
      onContinue();
    } else {
      setError(result.error);
      setMarkFields(result.markFields);
    }
  };

  return (
    <form class="panel" onSubmit={submit}>
      <header>
        <h2>Recover VaultKey</h2>
        <p class="muted">
          Step 1 of 2. Enter the 8 Secret Combinations you saved when creating your VaultKey: 3 numbers each, from 1 to{' '}
          {MAX_VALUE}. You can paste all 24 numbers into any box at once.
        </p>
      </header>
      <div class="combinations">
        {ROWS.map((row) => (
          <div class="combination-row" key={row}>
            <span class="combination-label">{row + 1}.</span>
            {Array.from({ length: PER_ROW }, (_, column) => {
              const index = row * PER_ROW + column;
              return (
                <input
                  key={index}
                  ref={(element) => {
                    inputs.current[index] = element;
                  }}
                  type="password"
                  inputMode="numeric"
                  autocomplete="off"
                  aria-label={`Secret Combination ${row + 1}, value ${column + 1}`}
                  aria-invalid={markFields && !isValidValue(values[index]!)}
                  value={values[index]}
                  onInput={(event) => update(index, (event.target as HTMLInputElement).value)}
                  onPaste={(event) => paste(index, event)}
                />
              );
            })}
          </div>
        ))}
      </div>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit">Continue</button>
        <button type="button" class="secondary" onClick={onCancel}>
          Back
        </button>
      </div>
    </form>
  );
}

function PassphraseStep({
  combinations,
  onBack,
  onDone,
}: {
  combinations: number[];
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
      const response = await send({ type: 'recover-vault-key', combinations, passphrase });
      if (response.ok) {
        setPassphrase('');
        onDone(response.state);
        return;
      }
      setError('failure' in response ? describeFailure(response.failure) : 'Recovery failed. Try again.');
      // As in Paste VaultKey: a weak passphrase stays so the preview can
      // explain it; any other refusal clears the field.
      if (!('failure' in response) || response.failure.code !== 'weak-passphrase') setPassphrase('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="panel" onSubmit={submit}>
      <header>
        <h2>Recover VaultKey</h2>
        <p class="muted">Step 2 of 2. Enter the passphrase that protects your VaultKey.</p>
      </header>
      <div class="field">
        <label for="recover-passphrase">VaultKey passphrase</label>
        <input
          id="recover-passphrase"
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
      </div>
      <StrengthPreview passphrase={passphrase} strength={strength} />
      {busy && <p class="muted" role="status">Looking for your VaultKey backup on the relays and Brave Sync servers…</p>}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={busy || passphrase === ''}>
          {busy ? 'Recovering…' : 'Recover VaultKey'}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </form>
  );
}

export function RecoverVaultKey({ onCancel, onDone }: { onCancel: () => void; onDone: (state: VaultState) => void }) {
  const [values, setValues] = useState<string[]>(() => Array<string>(SECRET_COMBINATION_COUNT).fill(''));
  const [step, setStep] = useState<'combinations' | 'passphrase'>('combinations');

  if (step === 'combinations') {
    return <CombinationsStep values={values} onChange={setValues} onContinue={() => setStep('passphrase')} onCancel={onCancel} />;
  }
  return (
    <PassphraseStep
      combinations={values.map(Number)}
      onBack={() => setStep('combinations')}
      onDone={(state) => {
        setValues(Array<string>(SECRET_COMBINATION_COUNT).fill(''));
        onDone(state);
      }}
    />
  );
}
