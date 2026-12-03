/**
 * The passphrase strength preview shared by Paste VaultKey and Recover
 * VaultKey. It explains the policy while the user types; the worker measures
 * again on submit, so the preview never decides anything.
 */
import { useEffect, useState } from 'preact/hooks';
import {
  evaluatePassphrase,
  hasMinimumLength,
  MIN_PASSPHRASE_LENGTH,
  MIN_STRENGTH_SCORE,
  measurePassphrase,
  type PassphraseStrength,
} from '../../onboarding/passphrase-policy.js';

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
export function useStrengthPreview(passphrase: string): PassphraseStrength | null {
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

export function StrengthPreview({ passphrase, strength }: { passphrase: string; strength: PassphraseStrength | null }) {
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
