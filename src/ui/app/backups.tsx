/**
 * Backup status in the app: the Vault Key's and each key's copies at every
 * source, what is running, and Back up now. Follows what Android shows on
 * `VaultKeyDetailScreen` and `KeyDetailScreen` (per-source status and a
 * "Consolidate backup" button), gathered on one screen.
 *
 * The page only reads `BackupOverview`, which holds states, times and coarse
 * error categories; the worker does all the work.
 */
import { useEffect, useState } from 'preact/hooks';
import type { BackupChangedMessage, BackupOverview, VaultState } from '../../messages.js';
import type { BackupErrorCategory } from '../../backup/error-category.js';
import type { KeySourceStatus } from '../../storage/key-backup-status.js';
import type { SourceBackupStatus } from '../../storage/vault-key-backup-status.js';
import { describeFailure, send } from '../shared/client.js';

/**
 * The backup overview, kept current: loaded once, then again on every
 * `backup-changed` broadcast and when the page becomes visible. `onChange`
 * runs on each broadcast too, so the key list can pick up restored keys.
 */
export function useBackupOverview(setState: (state: VaultState) => void, onChange?: () => void): BackupOverview | null {
  const [overview, setOverview] = useState<BackupOverview | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void send({ type: 'get-backup-status' }).then((response) => {
        if (!active) return;
        if (response.ok && 'backup' in response) setOverview(response.backup);
        else if (!response.ok && 'failure' in response) setState(response.state);
      });
    };
    const onMessage = (message: unknown) => {
      if ((message as BackupChangedMessage | null)?.type !== 'backup-changed') return;
      refresh();
      onChange?.();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    chrome.runtime.onMessage.addListener(onMessage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(onMessage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return overview;
}

function formatTime(millis: number | null): string {
  if (millis === null) return 'never';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(millis));
}

const ERROR_TEXT: Record<BackupErrorCategory, string> = {
  timeout: 'timed out',
  'network-unavailable': 'could not connect',
  'authentication-failed': 'authentication failed',
  'remote-protocol-error': 'unexpected answer',
  'remote-rejected': 'refused by the server',
  unknown: 'unexpected error',
};

/** One key at one source, in words. `running` tells a live step from one a stopped run left behind. */
export function describeKeySource(status: KeySourceStatus | undefined, running: boolean): string {
  if (status === undefined) return 'Not checked yet';
  const why = status.error === null ? '' : ` (${ERROR_TEXT[status.error]})`;
  switch (status.state) {
    case 'present':
      return 'Backed up';
    case 'write-confirmed':
      return 'Written, waiting for confirmation';
    case 'missing':
      return 'Not backed up yet';
    case 'checking':
      return running ? 'Checking…' : 'Check interrupted';
    case 'backing-up':
      return running ? 'Backing up…' : 'Backup interrupted';
    case 'backup-failed':
      return `Backup failed${why}`;
    case 'unknown':
      return `Could not check${why}`;
  }
}

function describeVaultKeySource(status: SourceBackupStatus | undefined): string {
  if (status === undefined) return 'Not checked yet';
  if (status.state === 'present') return 'Backed up';
  const stage = { index: 'could not check', write: 'write failed', verify: 'write not confirmed' }[status.stage];
  return `Failed: ${stage}`;
}

/** A key's copies counted, for its card: "Backed up to 3 of 4 sources". */
export function keyBackupSummary(overview: BackupOverview, createdAt: number): string {
  const statuses = overview.keys.statuses[String(createdAt)];
  if (statuses === undefined) return 'Backup not checked yet';
  const held = overview.sources.filter((source) => statuses[source.id]?.state === 'present').length;
  return `Backed up to ${held} of ${overview.sources.length} sources`;
}

/** The dot colour for a key's backup line: green when every source holds it, amber otherwise. */
export function keyBackupTone(overview: BackupOverview, createdAt: number): 'ok' | 'warn' | 'idle' {
  const statuses = overview.keys.statuses[String(createdAt)];
  if (statuses === undefined) return 'idle';
  return overview.sources.every((source) => statuses[source.id]?.state === 'present') ? 'ok' : 'warn';
}

/** The tone of one source's status text, for the dot beside it. */
function keySourceTone(status: KeySourceStatus | undefined): 'ok' | 'warn' | 'bad' | 'idle' {
  if (status === undefined) return 'idle';
  if (status.state === 'present') return 'ok';
  if (status.state === 'backup-failed' || status.state === 'unknown') return 'bad';
  return 'warn';
}

/** What the worker is doing, or waiting for, in one line; `null` when idle. */
function activityLine(overview: BackupOverview): string | null {
  const { running, waiting, retryAt, blocked } = overview.activity;
  if (running === 'vault-key') return 'Backing up the Vault Key…';
  if (running === 'keys') return 'Checking and backing up your keys…';
  if (running === 'key') return 'Backing up a key…';
  if (blocked === 'no-internet') return 'Backups are waiting for an internet connection.';
  if (blocked === 'device-time-incorrect') {
    return "Backups are paused: this computer's clock is more than 2 minutes off. Set the date and time automatically.";
  }
  if (retryAt !== null) return `Trying again at ${formatTime(retryAt)}.`;
  if (waiting > 0) return 'Backups are queued.';
  return null;
}

/** The strip above the key list: is the Vault Key safe, what is running, and the way to the Backups screen. */
export function BackupStrip({ overview, onOpen }: { overview: BackupOverview | null; onOpen: () => void }) {
  if (overview === null) return null;
  const activity = activityLine(overview);
  const held = overview.vaultKey.quorumReached;
  return (
    <div class="backup-strip" aria-live="polite">
      <div>
        <span class="status" data-tone={held ? 'ok' : 'bad'}>
          {held ? 'Vault Key backed up' : 'Vault Key not backed up yet'}
        </span>
        {!held && (
          <p class="muted small">It needs a copy on at least one relay and one Brave Sync server.</p>
        )}
        {overview.keys.pending > 0 && <p class="muted small">Some key backups are waiting for a retry.</p>}
        {activity && <p class="muted small">{activity}</p>}
      </div>
      <button type="button" class="secondary small" onClick={onOpen}>
        Backups
      </button>
    </div>
  );
}

/** Asks the worker to back up now; returns an error message, or `null`. */
async function backUpNow(request: { scope: 'all' } | { scope: 'key'; createdAt: number }, setState: (state: VaultState) => void) {
  const response = await send({ type: 'run-backup', ...request });
  if (response.ok) return null;
  if ('failure' in response) {
    setState(response.state);
    return describeFailure(response.failure);
  }
  return 'Could not start the backup. Try again.';
}

/** One row per source: its name and kind, a status, and when a copy was last confirmed. */
function SourceRows({
  overview,
  rows,
}: {
  overview: BackupOverview;
  rows: Array<{ id: string; text: string; tone: 'ok' | 'warn' | 'bad' | 'idle'; when: number | null }>;
}) {
  return (
    <ul class="sources">
      {overview.sources.map((source) => {
        const row = rows.find((r) => r.id === source.id)!;
        return (
          <li class="source" key={source.id}>
            <span class="source-name">
              {source.label} <span class="source-kind">{source.type === 'nostr-relay' ? 'Nostr relay' : 'Brave Sync'}</span>
            </span>
            <span class="status" data-tone={row.tone}>
              {row.text}
            </span>
            <span class="source-when">Last confirmed: {formatTime(row.when)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** One key's copies, on its details screen, with Back up now. */
export function KeyBackupStatus({
  overview,
  createdAt,
  setState,
}: {
  overview: BackupOverview | null;
  createdAt: number;
  setState: (state: VaultState) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  if (overview === null) return <p class="muted">Loading backup status…</p>;
  const statuses = overview.keys.statuses[String(createdAt)] ?? {};
  const running = overview.activity.running === 'keys' || overview.activity.runningKey === createdAt;
  const busy = running || overview.activity.waiting > 0;
  return (
    <div class="detail-section">
      <h3>Backup</h3>
      <SourceRows
        overview={overview}
        rows={overview.sources.map((s) => ({
          id: s.id,
          text: describeKeySource(statuses[s.id], running),
          tone: keySourceTone(statuses[s.id]),
          when: statuses[s.id]?.lastSuccessAt ?? null,
        }))}
      />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        class="secondary"
        disabled={busy}
        onClick={async () => setError(await backUpNow({ scope: 'key', createdAt }, setState))}
      >
        {running ? 'Backing up…' : 'Back up now'}
      </button>
    </div>
  );
}

/** The Backups screen: the Vault Key's copies, the keys' totals, and Back up now. */
export function Backups({ overview, onBack, setState }: { overview: BackupOverview | null; onBack: () => void; setState: (state: VaultState) => void }) {
  const [error, setError] = useState<string | null>(null);
  if (overview === null) {
    return (
      <section class="panel">
        <h2>Backups</h2>
        <p class="muted">Loading…</p>
      </section>
    );
  }
  const activity = activityLine(overview);
  const keyIds = Object.keys(overview.keys.statuses);
  const fullyBacked = keyIds.filter((id) => overview.sources.every((s) => overview.keys.statuses[id]![s.id]?.state === 'present')).length;
  return (
    <section class="panel">
      <header>
        <h2>Backups</h2>
        <p class="muted">
          Your Vault Key and keys are copied, encrypted, to two Nostr relays and two Brave Sync servers, the same ones the Android app uses.
        </p>
      </header>
      {activity && (
        <p class="notice" role="status">
          {activity}
        </p>
      )}
      <h3>Vault Key</h3>
      <p class={overview.vaultKey.quorumReached ? 'muted' : 'error'}>
        {overview.vaultKey.quorumReached
          ? 'Backed up: at least one relay and one Brave Sync server hold it.'
          : 'Not backed up yet: it needs a copy on at least one relay and one Brave Sync server. Until then, new keys cannot be created.'}
      </p>
      <SourceRows
        overview={overview}
        rows={overview.sources.map((s) => ({
          id: s.id,
          text: describeVaultKeySource(overview.vaultKey.sources[s.id]),
          tone: overview.vaultKey.sources[s.id]?.state === 'present' ? 'ok' : overview.vaultKey.sources[s.id] === undefined ? 'idle' : 'bad',
          when: overview.vaultKey.sources[s.id]?.lastSuccessAt ?? null,
        }))}
      />
      <p class="muted small">Last checked: {formatTime(overview.vaultKey.lastRunAt)}</p>
      <h3>Keys</h3>
      <p class="muted">
        {keyIds.length === 0
          ? 'No key backups checked yet.'
          : `${fullyBacked} of ${keyIds.length} ${keyIds.length === 1 ? 'key is' : 'keys are'} backed up to every source.`}{' '}
        Last full check: {formatTime(overview.keys.lastRunAt)}.
      </p>
      {overview.keys.pending > 0 && <p class="muted">Some key backups failed and will be retried at the next check.</p>}
      <p class="muted">Each key's details show its copies at every source.</p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button
          type="button"
          disabled={overview.activity.running !== null}
          onClick={async () => setError(await backUpNow({ scope: 'all' }, setState))}
        >
          {overview.activity.running !== null ? 'Backing up…' : 'Back up now'}
        </button>
        <button type="button" class="secondary" onClick={onBack}>
          Back
        </button>
      </div>
    </section>
  );
}
