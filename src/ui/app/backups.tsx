/**
 * Backup status in the app: the Vault Key's and each key's copies at every
 * source, what is running, and Consolidate Backup. Follows what Android shows on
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
import { CheckCircleIcon, Copyright, FailIcon, IdleIcon, Nav, SyncIcon, Warning } from '../shared/ui.js';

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
      return 'Synced';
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
  if (status.state === 'present') return 'Synced';
  const stage = { index: 'could not check', write: 'write failed', verify: 'write not confirmed' }[status.stage];
  return `Failed: ${stage}`;
}

/** The tone of one source's status text, for the icon and colour beside it. */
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

/**
 * A note above the key list when the backups need attention: the Vault Key is
 * not held yet, a run is going, or key backups wait for a retry. Nothing shows
 * when everything is backed up and idle. "Backups" opens the Backups screen,
 * which Settings also reaches.
 */
export function BackupStrip({ overview, onOpen }: { overview: BackupOverview | null; onOpen: () => void }) {
  if (overview === null) return null;
  const activity = activityLine(overview);
  const held = overview.vaultKey.quorumReached;
  if (held && activity === null && overview.keys.pending === 0) return null;
  return (
    <div class="notice" aria-live="polite">
      <p>
        <strong>{held ? 'Vault Key backed up' : 'Vault Key not backed up yet'}</strong>
      </p>
      {!held && <p class="muted">It needs a copy on at least one relay and one Brave Sync server.</p>}
      {overview.keys.pending > 0 && <p class="muted">Some key backups are waiting for a retry.</p>}
      {activity && <p class="muted">{activity}</p>}
      <button type="button" class="link" style={{ height: '32px' }} onClick={onOpen}>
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

const TONE_ICON = { ok: CheckCircleIcon, warn: SyncIcon, bad: FailIcon, idle: IdleIcon } as const;

/** One row per source, as the Figma "Backup Status" list: the source on the left, its state on the right. */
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
        const Icon = TONE_ICON[row.tone];
        return (
          <li class="source" key={source.id}>
            <span class="source-name" title={source.label}>
              {source.label}
            </span>
            <span class="state" data-tone={row.tone}>
              <Icon />
              {row.text}
            </span>
            <span class="source-when">
              {source.type === 'nostr-relay' ? 'Nostr relay' : 'Brave Sync'} · Last confirmed: {formatTime(row.when)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** One key's copies, on its details screen, with Consolidate Backup. */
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
  if (overview === null) return <p class="status-line">Loading backup status…</p>;
  const statuses = overview.keys.statuses[String(createdAt)] ?? {};
  const running = overview.activity.running === 'keys' || overview.activity.runningKey === createdAt;
  const busy = running || overview.activity.waiting > 0;
  return (
    <div>
      <h2 class="section-title">Backup Status</h2>
      <SourceRows
        overview={overview}
        rows={overview.sources.map((s) => ({
          id: s.id,
          text: describeKeySource(statuses[s.id], running),
          tone: keySourceTone(statuses[s.id]),
          when: statuses[s.id]?.lastSuccessAt ?? null,
        }))}
      />
      {error && <Warning>{error}</Warning>}
      <div class="actions-center">
        <button
          type="button"
          class="btn sm"
          disabled={busy}
          onClick={async () => setError(await backUpNow({ scope: 'key', createdAt }, setState))}
        >
          {running ? 'Backing up…' : 'Consolidate Backup'}
        </button>
      </div>
    </div>
  );
}

/** The Backups screen: the Vault Key's copies, the keys' totals, and Consolidate Backup. */
export function Backups({ overview, onBack, setState }: { overview: BackupOverview | null; onBack: () => void; setState: (state: VaultState) => void }) {
  const [error, setError] = useState<string | null>(null);
  if (overview === null) {
    return (
      <section class="screen">
        <Nav title="Backups" onBack={onBack} />
        <p class="loading">Loading…</p>
      </section>
    );
  }
  const activity = activityLine(overview);
  const keyIds = Object.keys(overview.keys.statuses);
  const fullyBacked = keyIds.filter((id) => overview.sources.every((s) => overview.keys.statuses[id]![s.id]?.state === 'present')).length;
  return (
    <section class="screen">
      <Nav title="Backups" onBack={onBack} />
      <p class="lead small" style={{ margin: '0 auto' }}>
        Your Vault Key and keys are copied, encrypted, to two Nostr relays and two Brave Sync servers, the same ones the Android app uses.
      </p>
      {activity && (
        <p class="notice" role="status" style={{ marginTop: '16px' }}>
          {activity}
        </p>
      )}
      <div class="divider" />
      <h2 class="section-title">VaultKey</h2>
      {overview.vaultKey.quorumReached ? (
        <p class="section-sub">Backed up: at least one relay and one Brave Sync server hold it.</p>
      ) : (
        <div style={{ marginTop: '8px' }}>
          <Warning alert={false}>
            Not backed up yet: it needs a copy on at least one relay and one Brave Sync server. Until then, new keys cannot be created.
          </Warning>
        </div>
      )}
      <SourceRows
        overview={overview}
        rows={overview.sources.map((s) => ({
          id: s.id,
          text: describeVaultKeySource(overview.vaultKey.sources[s.id]),
          tone: overview.vaultKey.sources[s.id]?.state === 'present' ? 'ok' : overview.vaultKey.sources[s.id] === undefined ? 'idle' : 'bad',
          when: overview.vaultKey.sources[s.id]?.lastSuccessAt ?? null,
        }))}
      />
      <p class="section-sub">Last checked: {formatTime(overview.vaultKey.lastRunAt)}</p>
      <div class="divider" />
      <h2 class="section-title">Keys</h2>
      <p class="section-sub">
        {keyIds.length === 0
          ? 'No key backups checked yet.'
          : `${fullyBacked} of ${keyIds.length} ${keyIds.length === 1 ? 'key is' : 'keys are'} backed up to every source.`}{' '}
        Last full check: {formatTime(overview.keys.lastRunAt)}.
      </p>
      {overview.keys.pending > 0 && <p class="section-sub">Some key backups failed and will be retried at the next check.</p>}
      <p class="section-sub">Each key's details show its copies at every source.</p>
      {error && (
        <div style={{ marginTop: '16px' }}>
          <Warning>{error}</Warning>
        </div>
      )}
      <div class="actions-center">
        <button
          type="button"
          class="btn sm"
          disabled={overview.activity.running !== null}
          onClick={async () => setError(await backUpNow({ scope: 'all' }, setState))}
        >
          {overview.activity.running !== null ? 'Backing up…' : 'Consolidate Backup'}
        </button>
      </div>
      <div class="bottom">
        <Copyright />
      </div>
    </section>
  );
}
