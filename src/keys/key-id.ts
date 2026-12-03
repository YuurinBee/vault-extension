/**
 * Creation IDs for new associated keys.
 *
 * Same scheme as Android (`domain/KeyId.kt` `newKeyCreatedAt` and
 * `KeyService.nextCreatedAt` in `vault-kotlin`): wall-clock microseconds whose
 * sub-millisecond part is a random 1–999 instead of zeros. The ID is the key's
 * canonical identifier on every backup source, so two keys made in the same
 * millisecond, on any device, must still differ.
 *
 * The monotonic guard differs on purpose. Android keeps the last issued ID in
 * a process-wide counter. The extension's service worker is stopped and
 * restarted at any moment, so a counter would reset; the guard is taken from
 * the IDs already stored instead, which also survives a browser restart.
 */

/** Android's `newKeyCreatedAt`: `nowMillis * 1000 + random(1..999)`. */
export function newKeyCreatedAt(nowMillis: number, randomTail: () => number = randomSubMillisecondTail): number {
  return nowMillis * 1000 + randomTail();
}

/** A uniformly random integer in 1–999 from the platform's secure generator. */
export function randomSubMillisecondTail(): number {
  // 999 does not divide 2^32 evenly; rejecting the top sliver keeps it uniform.
  const limit = Math.floor(0x1_0000_0000 / 999) * 999;
  const word = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(word);
    if (word[0]! < limit) return (word[0]! % 999) + 1;
  }
}

/**
 * The next ID: a fresh candidate, but always above every stored ID, so IDs
 * never repeat or go backwards when the clock is set back (NTP correction,
 * manual change), matching Android's `maxOf(candidate, previous + 1)`.
 */
export function nextCreatedAt(storedIds: readonly number[], nowMillis: number, randomTail?: () => number): number {
  const candidate = newKeyCreatedAt(nowMillis, randomTail);
  const highest = storedIds.reduce((max, id) => Math.max(max, id), 0);
  return Math.max(candidate, highest + 1);
}
