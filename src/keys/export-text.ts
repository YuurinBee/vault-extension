/**
 * The self-describing text a key is exported as, to the clipboard or a QR code.
 *
 * Same text as Android's `LocalKeyBackupShare.keyExportText`
 * (`ui/keys/LocalKeyBackupShare.kt` in `vault-kotlin`), so an export from
 * either app reads the same and imports the same:
 *
 *     -----BEGIN OPENSSH PRIVATE KEY-----
 *     <the whole container as ONE line of Base64, not wrapped>
 *     -----END OPENSSH PRIVATE KEY-----
 *     unixTimestamp:<creation ID>
 *     label:<name, or empty>
 *     createdAt:<creation time, human-readable>
 *
 * The key stays passphrase-encrypted: the text never holds a plaintext key.
 * No Nostr identity is written, so an export does not link the key to one.
 */
import { decodeOpenSSHPem } from 'meltify-ts';
import { toOpenSshPem } from '../crypto/ssh-key.js';
import type { AssociatedKeyRecord } from '../storage/associated-keys.js';

/**
 * Android's `formatKeyCreatedAt`: `SimpleDateFormat("EEEE, MMM d, yyyy h:mm a")`
 * in the device locale and time zone, for example
 * "Thursday, Dec 3, 2026 8:35 PM". Built from `Intl` parts so the layout is
 * Android's fixed pattern in every locale (Intl's own layout would add words
 * such as "at"). Only people read this line; importers use `unixTimestamp:`.
 */
export function formatKeyCreatedAt(createdAt: number, locale?: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  }).formatToParts(new Date(Math.floor(createdAt / 1000)));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')}, ${part('month')} ${part('day')}, ${part('year')} ${part('hour')}:${part('minute')} ${part('dayPeriod')}`;
}

export function keyExportText(record: AssociatedKeyRecord, locale?: string, timeZone?: string): string {
  // Re-encoded from the decoded bytes, so any stored text form exports the same one line.
  const body = decodeOpenSSHPem(toOpenSshPem(record.container)).b64;
  return [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    body,
    '-----END OPENSSH PRIVATE KEY-----',
    `unixTimestamp:${record.createdAt}`,
    `label:${record.keyName?.trim() ?? ''}`,
    `createdAt:${formatKeyCreatedAt(record.createdAt, locale, timeZone)}`,
  ].join('\n');
}
