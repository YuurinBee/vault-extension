/**
 * The Vault Key passphrase policy (decision D9), applied when a Vault Key is
 * pasted, scanned or recovered.
 *
 * Source of truth in `vault-kotlin`:
 * - `ui/onboarding/createvaultkey/VaultKeyPassphrasePolicy.kt`: a 12-character
 *   length floor and a zxcvbn score floor of 3. No character-class rules.
 * - `ui/onboarding/createvaultkey/PassphraseStrengthChecker.kt`: zxcvbn with
 *   the product terms below, and input over 256 characters scored 0.
 *
 * Android uses zxcvbn4j, a Java port of Dropbox zxcvbn 4.4.2. The extension
 * uses that same 4.4.2 release (`zxcvbn` on npm) rather than `zxcvbn-ts`, whose
 * dictionaries and scoring differ, so a passphrase Android accepted is not
 * refused here when the same Vault Key is pasted (see the plan's Decisions).
 */
import zxcvbn from 'zxcvbn';

/** Length floor. Higher than NIST's 8 because this passphrase protects an offline-attackable key. */
export const MIN_PASSPHRASE_LENGTH = 12;

/**
 * Lowest accepted zxcvbn score. Score 3 is "safely unguessable" against an
 * offline attack on a slow salted hash, which is what bcrypt_pbkdf is.
 */
export const MIN_STRENGTH_SCORE = 3;

/**
 * Longer input is not measured and scores 0. zxcvbn's work grows faster than
 * linearly, and measuring only a prefix could score *higher* than the whole
 * string deserves (a repeat cut mid-pattern loses its repeat match), so the
 * policy fails closed instead.
 */
export const MAX_MEASURED_LENGTH = 256;

/**
 * Words that are guessable for this product even though they are not famous
 * passwords. Declaring them makes `vaultkey1234!` score as guessable.
 */
const PRODUCT_TERMS = ['zenten', 'vault', 'vaultkey'];

/**
 * What the UI shows about a passphrase. Non-secret: unlike Android's model it
 * carries no matched fragments of the passphrase, only scores and advice.
 */
export interface PassphraseStrength {
  /** zxcvbn score, 0 (trivially guessable) to 4 (very unguessable). */
  score: number;
  /** Seconds to crack offline against a slow hash such as bcrypt_pbkdf: the realistic figure. */
  offlineSlowHashSeconds: number;
  /** zxcvbn's warning, or an empty string. English library text. */
  warning: string;
  /** zxcvbn's suggestions. English library text. */
  suggestions: string[];
}

export interface PassphraseRequirements {
  hasMinimumLength: boolean;
  /** False while the strength is not measured yet: "not measured" never counts as strong. */
  hasSufficientStrength: boolean;
}

/** Cheap first check; input that fails it is not worth measuring. */
export function hasMinimumLength(passphrase: string): boolean {
  // `length` counts UTF-16 code units, the same unit as Kotlin's CharSequence.length.
  return passphrase.length >= MIN_PASSPHRASE_LENGTH;
}

/** Runs zxcvbn. Synchronous and CPU-bound: up to a few hundred ms at the length bound. */
export function measurePassphrase(passphrase: string): PassphraseStrength {
  if (passphrase.length > MAX_MEASURED_LENGTH) {
    return { score: 0, offlineSlowHashSeconds: 0, warning: '', suggestions: [] };
  }
  const result = zxcvbn(passphrase, PRODUCT_TERMS);
  return {
    score: result.score,
    offlineSlowHashSeconds: Number(result.crack_times_seconds.offline_slow_hashing_1e4_per_second),
    warning: result.feedback.warning,
    suggestions: result.feedback.suggestions,
  };
}

export function evaluatePassphrase(passphrase: string, strength: PassphraseStrength | null): PassphraseRequirements {
  return {
    hasMinimumLength: hasMinimumLength(passphrase),
    hasSufficientStrength: strength !== null && strength.score >= MIN_STRENGTH_SCORE,
  };
}

/** The full check, measuring afresh. Used on submit, never a cached preview. */
export function isPassphraseAcceptable(passphrase: string): boolean {
  // Skip the estimator for input that already fails the length rule.
  if (!hasMinimumLength(passphrase)) return false;
  const requirements = evaluatePassphrase(passphrase, measurePassphrase(passphrase));
  return requirements.hasMinimumLength && requirements.hasSufficientStrength;
}
