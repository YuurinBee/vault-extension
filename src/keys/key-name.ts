/**
 * Rules for the name a user gives a new associated key.
 *
 * Same rules as Android's `KeyService.createAssociatedKey` (`domain/KeyService.kt`
 * in `vault-kotlin`), so a name one app accepts the other accepts too:
 * - surrounding whitespace is trimmed;
 * - 3–128 characters, counted in UTF-16 code units as Kotlin's `String.length` does;
 * - the name must not contain "vault" in any spelling, because a key named
 *   like the Vault Key could be mistaken for it.
 */
export const MIN_KEY_NAME_LENGTH = 3;
export const MAX_KEY_NAME_LENGTH = 128;
/** Android's 99-key ceiling on user-created keys. Restored keys are exempt. */
export const MAX_ASSOCIATED_KEYS = 99;

const RESERVED_TERM = 'vault';

export type KeyNameError = 'length' | 'reserved';

/**
 * Android's `containsReservedKeyNameTerm`: fold to NFKC (so full-width and
 * other compatibility letters become plain ones), keep letters only, lowercase,
 * and look for "vault". Digits, spaces and symbols are dropped, so
 * "Vault-Key", "v a u l t" and "my.vault" all match.
 *
 * Kotlin's `Char.isLetter` and `lowercaseChar` see one UTF-16 unit at a time,
 * so this walks units too, not code points: a letter outside the Basic
 * Multilingual Plane is two surrogate units, neither a letter, and is dropped
 * on both platforms. `lowercaseChar` uses Unicode's one-character mapping;
 * JavaScript's `toLowerCase` uses the full one, which differs only for
 * U+0130 (İ → "i" plus a combining dot), so only its first unit is kept.
 */
export function containsReservedKeyNameTerm(name: string): boolean {
  const folded = name.normalize('NFKC');
  let letters = '';
  for (let i = 0; i < folded.length; i += 1) {
    const unit = folded.charAt(i);
    if (/\p{L}/u.test(unit)) letters += unit.toLowerCase().charAt(0);
  }
  return letters.includes(RESERVED_TERM);
}

/** The trimmed name, or why it is refused. Length is checked first, as on Android. */
export function checkKeyName(raw: string): { ok: true; name: string } | { ok: false; error: KeyNameError } {
  const name = raw.trim();
  if (name.length < MIN_KEY_NAME_LENGTH || name.length > MAX_KEY_NAME_LENGTH) return { ok: false, error: 'length' };
  if (containsReservedKeyNameTerm(name)) return { ok: false, error: 'reserved' };
  return { ok: true, name };
}
