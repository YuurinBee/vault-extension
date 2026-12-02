/**
 * Pins the passphrase policy to Android's own test cases
 * (`ZxcvbnPassphraseStrengthCheckerTest.kt` and `VaultKeyPassphrasePolicyTest.kt`
 * in `vault-kotlin`), so the extension accepts and refuses the same passphrases.
 */
import { describe, expect, it } from 'vitest';
import {
  evaluatePassphrase,
  isPassphraseAcceptable,
  MAX_MEASURED_LENGTH,
  MIN_PASSPHRASE_LENGTH,
  MIN_STRENGTH_SCORE,
  measurePassphrase,
  type PassphraseStrength,
} from '../../src/onboarding/passphrase-policy.js';
import { ENCRYPTED_FIXTURE_PASSPHRASE } from '../golden/vectors.js';

const scored = (score: number): PassphraseStrength => ({ score, offlineSlowHashSeconds: 1, warning: '', suggestions: [] });

describe('passphrase strength (Android parity)', () => {
  it.each(['Password1!', 'P@ssw0rd', 'Qwerty123!', 'iloveyou1234', 'dragon1234567'])(
    'scores the predictable mutation %j below the floor',
    (passphrase) => {
      const strength = measurePassphrase(passphrase);
      expect(strength.score).toBeLessThan(MIN_STRENGTH_SCORE);
      expect(strength.offlineSlowHashSeconds).toBeGreaterThan(0);
    },
  );

  it.each(['correcthorsebatterystaple', 'Correct1 horse!', 'First1 passphrase!'])(
    'scores the multi-word passphrase %j at or above the floor',
    (passphrase) => {
      expect(measurePassphrase(passphrase).score).toBeGreaterThanOrEqual(MIN_STRENGTH_SCORE);
      expect(isPassphraseAcceptable(passphrase)).toBe(true);
    },
  );

  it('treats product names as guessable', () => {
    expect(measurePassphrase('vaultkey1234!').score).toBeLessThan(MIN_STRENGTH_SCORE);
    expect(isPassphraseAcceptable('vaultkey1234!')).toBe(false);
  });

  it('scores input past the measurement bound as 0 instead of measuring a prefix', () => {
    const enormous = 'Correct1 horse!'.repeat(30);
    expect(enormous.length).toBeGreaterThan(MAX_MEASURED_LENGTH);
    expect(measurePassphrase(enormous).score).toBe(0);
    expect(isPassphraseAcceptable(enormous)).toBe(false);
  });

  it('carries no part of the passphrase in its result', () => {
    expect(JSON.stringify(measurePassphrase('Correct1 horse!'))).not.toContain('horse');
  });

  it('accepts the golden fixture passphrase, so the Android test key can be pasted', () => {
    expect(isPassphraseAcceptable(ENCRYPTED_FIXTURE_PASSPHRASE)).toBe(true);
  });
});

describe('passphrase requirements', () => {
  it('refuses input below the length floor however strong it scores', () => {
    const tooShort = 'a'.repeat(MIN_PASSPHRASE_LENGTH - 1);
    expect(evaluatePassphrase(tooShort, scored(4))).toEqual({ hasMinimumLength: false, hasSufficientStrength: true });
    expect(isPassphraseAcceptable('Xq7#vL2!pZ')).toBe(false);
  });

  it('refuses a score one below the floor and accepts both floors exactly', () => {
    const atLength = 'a'.repeat(MIN_PASSPHRASE_LENGTH);
    expect(evaluatePassphrase(atLength, scored(MIN_STRENGTH_SCORE - 1)).hasSufficientStrength).toBe(false);
    expect(evaluatePassphrase(atLength, scored(MIN_STRENGTH_SCORE))).toEqual({
      hasMinimumLength: true,
      hasSufficientStrength: true,
    });
  });

  it('treats an unmeasured passphrase as not yet strong enough', () => {
    expect(evaluatePassphrase('correct horse battery', null)).toEqual({
      hasMinimumLength: true,
      hasSufficientStrength: false,
    });
  });
});
