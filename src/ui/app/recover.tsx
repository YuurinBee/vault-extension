/**
 * Recover VaultKey, in Android's two steps (`RecoverVaultKeyScreens.kt`):
 * 1. The 24 Secret Combination values, shown as 8 rows of 3 like the ones the
 *    user wrote down. Continue checks every value is 1–2048 and that the 24
 *    pass the BIP-39 checksum, before anything leaves the page.
 * 2. The passphrase, with the strength preview. Recover sends both to the
 *    worker, which checks everything again, reads the backups and unlocks.
 *
 * Step 1 is a dial, like the Android app's wheel and the Figma "Secret
 * Combinations" frame: three rows show, the middle one in focus and the ones
 * above and below dimmed (`.dial` in styles.css). The dial follows the
 * keyboard: four digits move to the next box, finishing a row rolls the next
 * one into the middle, and the arrow keys move between rows. Scrolling the
 * dial or clicking a dimmed row brings that row into focus. Like the Figma
 * frame and the Android screen, nothing sits above the dial; one hint line and
 * "Show numbers" sit below it.
 * Rows and boxes grow with the window height. Every box is a real input, so
 * Tab and typing move through all 24 values in order. The values are hidden as
 * typed, as on Android (`KeyboardType.NumberPassword`), and "Show numbers"
 * reveals them for checking against the written copy.
 *
 * The values stay in this component's memory while moving between the two
 * steps, so Back keeps them, and are dropped on success or when the user
 * leaves Recover.
 */
import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { mnemonicFromSecretCombinations } from '../../backup/identities.js';
import { SECRET_COMBINATION_COUNT, type VaultState } from '../../messages.js';
import { describeFailure, send } from '../shared/client.js';
import { CheckCircleIcon, EyeIcon, Hero, Nav, PasswordField, Warning } from '../shared/ui.js';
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
  // After Continue finds a value out of range, the boxes that need fixing are
  // pointed out one at a time: only the first of them is outlined in red, and
  // the outline moves on as each is fixed, until every box is in range.
  const [markFields, setMarkFields] = useState(false);
  // Off by default: the values are as sensitive as a recovery phrase.
  const [visible, setVisible] = useState(false);
  // The row in the middle of the dial, which takes the typing.
  const [active, setActive] = useState(0);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const rows = useRef<Array<HTMLDivElement | null>>([]);
  const dial = useRef<HTMLDivElement>(null);
  // The newest values and middle row. The scroll listener (attached once)
  // reads them, and `update` writes the values here before React-style state
  // catches up, so two entries in quick succession (a password manager
  // filling the boxes, say) cannot overwrite each other.
  const latest = useRef({ values, active });
  latest.current = { values, active };

  // A row counts as complete when its three values are each 1–2048; the
  // checksum is only checked on Continue.
  const rowDone = (row: number) => values.slice(row * PER_ROW, row * PER_ROW + PER_ROW).every(isValidValue);
  const doneCount = ROWS.filter(rowDone).length;
  const firstToFix = markFields ? values.findIndex((value) => !isValidValue(value)) : -1;

  /** Rolls the dial so `row` sits in the middle slot. */
  const centre = (row: number) => {
    const box = dial.current;
    const element = rows.current[row];
    if (!box || !element) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: element.offsetTop - (box.clientHeight - element.offsetHeight) / 2, behavior: still ? 'auto' : 'smooth' });
  };

  /** The first box of `row` still to fill, or its first box when all are filled. */
  const firstOpenBox = (row: number, current: string[]) => {
    const column = [0, 1, 2].find((c) => !isValidValue(current[row * PER_ROW + c]!)) ?? 0;
    return row * PER_ROW + column;
  };

  /** Brings `row` into the middle and puts the caret in it. */
  const goTo = (row: number) => {
    setActive(row);
    centre(row);
    inputs.current[firstOpenBox(row, values)]?.focus({ preventScroll: true });
  };

  // When the user scrolls the dial (wheel, trackpad or touch) and it comes to
  // rest, the row it rests on becomes the one to type in. Scrolls the page
  // starts itself (rolling to a focused box) are ignored here, so a late
  // "scroll ended" can never pull the caret away from where the user is typing.
  const userScrolled = useRef(false);
  useEffect(() => {
    const box = dial.current;
    if (!box) return;
    const markUserScroll = () => {
      userScrolled.current = true;
    };
    const onRest = () => {
      if (!userScrolled.current) return;
      userScrolled.current = false;
      const middle = box.scrollTop + box.clientHeight / 2;
      let nearest = 0;
      let distance = Infinity;
      rows.current.forEach((element, row) => {
        if (!element) return;
        const d = Math.abs(element.offsetTop + element.offsetHeight / 2 - middle);
        if (d < distance) {
          distance = d;
          nearest = row;
        }
      });
      if (nearest === latest.current.active) return;
      setActive(nearest);
      if (!rows.current[nearest]?.contains(document.activeElement)) {
        inputs.current[firstOpenBox(nearest, latest.current.values)]?.focus({ preventScroll: true });
      }
    };
    box.addEventListener('wheel', markUserScroll, { passive: true });
    box.addEventListener('touchstart', markUserScroll, { passive: true });
    box.addEventListener('scrollend', onRest);
    return () => {
      box.removeEventListener('wheel', markUserScroll);
      box.removeEventListener('touchstart', markUserScroll);
      box.removeEventListener('scrollend', onRest);
    };
  }, []);

  const update = (index: number, text: string) => {
    // Digits only, at most four, as Android's number field allows.
    const digits = text.replace(/\D/g, '').slice(0, 4);
    const next = [...latest.current.values];
    next[index] = digits;
    latest.current.values = next;
    onChange(next);
    if (!markFields) {
      setError(null);
    } else if (next.every(isValidValue)) {
      // The last box to fix is fixed: the range error is resolved.
      setError(null);
      setMarkFields(false);
    }
    // Four digits cannot grow further, so move on, as Android does: to the
    // next box, or, while fixing boxes after Continue, to the next red one.
    // Moving to another row rolls the dial (see the input's onFocus).
    if (digits.length === 4) {
      const target = markFields ? next.findIndex((value) => !isValidValue(value)) : index + 1;
      if (target >= 0) inputs.current[target]?.focus();
    }
  };

  /** Up and Down move to the same box in the row above or below. */
  const keyDown = (index: number, event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? PER_ROW : event.key === 'ArrowUp' ? -PER_ROW : 0;
    const target = inputs.current[index + step];
    if (step === 0 || !target) return;
    event.preventDefault();
    target.focus();
  };

  /** Pasting all 24 values (from a note, say) fills every box at once. */
  const paste = (index: number, event: ClipboardEvent) => {
    const numbers = (event.clipboardData?.getData('text') ?? '').match(/\d+/g) ?? [];
    if (numbers.length !== SECRET_COMBINATION_COUNT) return; // a single value pastes normally
    event.preventDefault();
    latest.current.values = numbers.map((n) => n.slice(0, 4));
    onChange(latest.current.values);
    setError(null);
    setMarkFields(false);
    inputs.current[index]?.blur();
  };

  const submit = (event: Event) => {
    event.preventDefault();
    const result = checkCombinations(values);
    if (result.ok) {
      onContinue();
      return;
    }
    setError(result.error);
    setMarkFields(result.markFields);
    // Roll to the first box that needs fixing, so the user sees what is wrong.
    const bad = values.findIndex((value) => !isValidValue(value));
    if (bad >= 0) {
      setActive(Math.floor(bad / PER_ROW));
      centre(Math.floor(bad / PER_ROW));
      inputs.current[bad]?.focus({ preventScroll: true });
    }
  };

  return (
    <form class="screen combos-screen" onSubmit={submit}>
      <Nav onBack={onCancel} />
      <div class="hero">
        <h1 class="hero-title" style={{ marginTop: 0 }}>
          Secret Combinations
        </h1>
        <p class="lead combos-lead">
          Enter the 8 Secret Combinations you saved when creating your VaultKey. Every value has to be correct.
        </p>
      </div>
      <div class="dial-area">
        {/* Where the user is, for screen readers; sighted users see the dial. */}
        <p class="sr-only" aria-live="polite">
          Combination {active + 1} of {ROWS.length}. {doneCount} of {ROWS.length} complete.
        </p>
        <div class="dial" ref={dial} role="group" aria-label="Secret Combinations">
          {ROWS.map((row) => (
            <div
              class="dial-row"
              key={row}
              ref={(element) => {
                rows.current[row] = element;
              }}
              data-active={row === active ? '' : undefined}
              // Rows above the middle fade upwards, rows below fade downwards.
              data-pos={row < active ? 'above' : row > active ? 'below' : undefined}
              data-done={rowDone(row) ? '' : undefined}
              onClick={(event) => {
                // A click on a dimmed row (not on one of its boxes) rolls it in.
                if (row !== active && !(event.target instanceof HTMLInputElement)) goTo(row);
              }}
            >
              <span class="combination-label">{rowDone(row) ? <CheckCircleIcon size={18} /> : `${row + 1}.`}</span>
              <div class="combination-boxes">
                {Array.from({ length: PER_ROW }, (_, column) => {
                  const index = row * PER_ROW + column;
                  return (
                    <Fragment key={index}>
                      {column > 0 && (
                        <span class="dash" aria-hidden="true">
                          –
                        </span>
                      )}
                      <input
                        ref={(element) => {
                          inputs.current[index] = element;
                        }}
                        // Preact types each input `type` separately; one element
                        // switching keeps focus and caret where swapping would not.
                        type={(visible ? 'text' : 'password') as 'text'}
                        inputMode="numeric"
                        autocomplete="off"
                        aria-label={`Secret Combination ${row + 1}, value ${column + 1}`}
                        aria-invalid={index === firstToFix}
                        value={values[index]}
                        onFocus={(event) => {
                          // Tab, four digits or a click moved here: roll this row to the
                          // middle, and select the value so typing replaces it.
                          (event.currentTarget as HTMLInputElement).select();
                          setActive(row);
                          centre(row);
                        }}
                        onKeyDown={(event) => keyDown(index, event)}
                        onInput={(event) => update(index, (event.target as HTMLInputElement).value)}
                        onPaste={(event) => paste(index, event)}
                      />
                    </Fragment>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <p class="dial-hint">Scroll to view all 8 combinations, or paste all 24 numbers at once.</p>
        <button type="button" class="toggle" aria-pressed={visible} onClick={() => setVisible(!visible)}>
          <EyeIcon crossed={visible} />
          {visible ? 'Hide numbers' : 'Show numbers'}
        </button>
      </div>
      {/* The error sits just above Continue, as warnings do in the Figma frames. */}
      <div class="bottom">
        {error && (
          <div class="bottom-warn">
            <Warning>{error}</Warning>
          </div>
        )}
        <button type="submit" class="btn">
          Continue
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
    <form class="screen" onSubmit={submit}>
      <Nav onBack={onBack} backDisabled={busy} />
      <Hero art="lockarrow" title="Enter Passphrase">
        Enter the passphrase that protects your VaultKey.
      </Hero>
      <div class="body">
        <PasswordField
          id="recover-passphrase"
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
        {busy && (
          <p class="status-line" role="status">
            Looking for your VaultKey backup on the relays and Brave Sync servers…
          </p>
        )}
        {error && <Warning>{error}</Warning>}
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={busy || passphrase === ''}>
          {busy ? 'Recovering…' : 'Recover VaultKey'}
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
