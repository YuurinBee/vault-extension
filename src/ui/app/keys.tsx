/**
 * The unlocked app: the associated key list, key details, and Create New Key.
 *
 * Follows Android's `KeysListScreen`, `KeyCard`, `KeyDetailScreen`,
 * `NewKeyScreen` and `LocalKeyBackupScreen` (`ui/keys/`, `ui/newkey/` in
 * `vault-kotlin`). The list and details show public values only. The
 * encrypted export reaches the page only to draw its QR code, after the
 * passphrase check, and is dropped when the code is closed; clipboard copies
 * are made by the worker, so their text never reaches the page.
 *
 * Layout follows the Figma file: one screen at a time (Keys, Key Details,
 * Create New Key, Settings, Backups), each with a Back link, instead of a list
 * beside the details.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { BackupOverview, KeyList, KeySummary, VaultState } from '../../messages.js';
import { MAX_KEY_NAME_LENGTH, MIN_KEY_NAME_LENGTH } from '../../keys/key-name.js';
import { formatKeyCreatedAt } from '../../keys/export-text.js';
import { clearClipboard, describeFailure, send } from '../shared/client.js';
import { Backups, BackupStrip, KeyBackupStatus, useBackupOverview } from './backups.js';
import { KeyQrCode } from './key-qr.js';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  CopyIcon,
  Copyright,
  GearIcon,
  Hero,
  LockIcon,
  Nav,
  PasswordField,
  PersonIcon,
  PlusIcon,
  Warning,
} from '../shared/ui.js';

type View =
  | { name: 'list' }
  | { name: 'details'; createdAt: number }
  | { name: 'create' }
  | { name: 'settings' }
  | { name: 'backups' };

/** Android's `keyIdChunks`: the creation ID in groups of four digits. */
export function formatKeyId(createdAt: number): string {
  return String(createdAt).match(/.{1,4}/g)!.join(' ');
}

/** Android's `formatKeyCreatedAt` ("EEEE, MMM d, yyyy h:mm a"), the same text the export writes. */
const formatCreatedAt = (createdAt: number) => formatKeyCreatedAt(createdAt);

/** The month a key was created in ("December 2026"), for the separators between groups on the list. */
function formatCreatedMonth(createdAt: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(Math.floor(createdAt / 1000)));
}

/** Keys grouped by creation month, newest first, keeping the order they came in. */
function groupByMonth(keys: KeySummary[]): Array<{ month: string; keys: KeySummary[] }> {
  const groups: Array<{ month: string; keys: KeySummary[] }> = [];
  for (const key of keys) {
    const month = formatCreatedMonth(key.createdAt);
    const last = groups[groups.length - 1];
    if (last?.month === month) last.keys.push(key);
    else groups.push({ month, keys: [key] });
  }
  return groups;
}

/** The Figma key card: name, the creation ID in groups of four, and when it was created. */
function KeyCard({ keySummary, onOpen }: { keySummary: KeySummary; onOpen?: () => void }) {
  // A restored key without a name shows no name at all, never an identifier
  // in its place (Android's `keyCardIdentity`).
  const name = keySummary.keyName?.trim() ?? '';
  const body = (
    <>
      <span class="key-name">
        <PersonIcon />
        {name}
      </span>
      <span class="key-id" translate={false}>
        {formatKeyId(keySummary.createdAt)}
      </span>
      <span class="key-meta">Created on {formatCreatedAt(keySummary.createdAt)}</span>
    </>
  );
  return onOpen ? (
    <button type="button" class="key-card" onClick={onOpen} aria-label={`${name || 'Unnamed key'}, ${formatKeyId(keySummary.createdAt)}`}>
      {body}
    </button>
  ) : (
    <div class="key-card">{body}</div>
  );
}

/** A public value in a card, with a copy button. Public data needs no clipboard clearing. */
function CopyableValue({ label, value, children }: { label: string; value: string | null; children?: ComponentChildren }) {
  const [copied, setCopied] = useState(false);
  return (
    <div class="value-card">
      <span class="value">{value ?? 'Unavailable'}</span>
      {children}
      {value !== null && (
        <button
          type="button"
          class="icon-btn"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? <CheckCircleIcon size={15} /> : <CopyIcon />}
        </button>
      )}
      <span class="sr-only" aria-live="polite">
        {copied ? 'Copied' : ''}
      </span>
    </div>
  );
}

/** Android's `SensitiveClipboard.CLEAR_DELAY_SECONDS`, for the copied notice. */
const CLEAR_DELAY_SECONDS = 60;

type ExportAction = 'clipboard' | 'qr';

/**
 * Android's `ExportPassphraseDialog`: the passphrase protecting this key is
 * entered before either export runs. The field is cleared whatever the outcome.
 */
function ExportPassphrase({
  action,
  createdAt,
  onDone,
  onCancel,
  setState,
}: {
  action: ExportAction;
  createdAt: number;
  onDone: (result: { exportText: string } | { clipboardClearsAt: number }) => void;
  onCancel: () => void;
  setState: (state: VaultState) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await send({ type: 'export-key', createdAt, passphrase, destination: action });
      if (response.ok && 'exportText' in response) onDone({ exportText: response.exportText });
      else if (response.ok && 'clipboardClearsAt' in response) onDone({ clipboardClearsAt: response.clipboardClearsAt });
      else if (!response.ok && 'failure' in response) {
        setState(response.state);
        setError(describeFailure(response.failure));
      } else setError('Could not export the key. Try again.');
    } finally {
      setPassphrase('');
      setBusy(false);
    }
  };

  return (
    <form class="sheet" onSubmit={submit}>
      <h2>Confirm passphrase</h2>
      <p>
        {action === 'qr'
          ? 'Re-enter the passphrase that protects this key before showing its encrypted key as a QR code.'
          : 'Re-enter the passphrase that protects this key before exporting its encrypted key.'}
      </p>
      <PasswordField
        id="export-passphrase"
        label="VaultKey Passphrase"
        value={passphrase}
        disabled={busy}
        autofocus
        invalid={error !== null}
        onInput={setPassphrase}
      />
      {error && <Warning>{error}</Warning>}
      <div class="sheet-actions">
        <button type="button" class="text-btn" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" class="btn sm" style={{ width: '160px' }} disabled={busy}>
          {busy ? 'Verifying…' : 'Confirm'}
        </button>
      </div>
    </form>
  );
}

function KeyDetails({
  keySummary,
  overview,
  onBack,
  setState,
}: {
  keySummary: KeySummary;
  overview: BackupOverview | null;
  onBack: () => void;
  setState: (state: VaultState) => void;
}) {
  const [pending, setPending] = useState<ExportAction | null>(null);
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The details replace the list, so the button that was focused is gone:
  // move focus to the screen title so keyboard and screen-reader users land here.
  useEffect(() => {
    heading.current?.focus();
  }, []);
  // Set only after the passphrase check, and dropped on Close.
  const [qrText, setQrText] = useState<string | null>(null);

  const start = (action: ExportAction) => {
    setCopied(false);
    setQrText(null);
    setPending(action);
  };

  return (
    <section class="screen">
      <Nav title="Key Details" onBack={onBack} titleRef={heading} />
      <KeyCard keySummary={keySummary} />
      <p class="section-label">SSH Public Key</p>
      <CopyableValue label="SSH public key" value={keySummary.publicKey} />
      <p class="section-label">SSH Key Fingerprint</p>
      <CopyableValue label="SSH key fingerprint" value={keySummary.fingerprint}>
        <span class="meta">KDF rounds: {keySummary.rounds ?? 'Unavailable'}</span>
      </CopyableValue>
      <div class="actions-center">
        <button type="button" class="btn sm" onClick={() => start('clipboard')}>
          Export Key to Clipboard
        </button>
        <button type="button" class="btn sm" onClick={() => start('qr')}>
          Show Key as QR Code
        </button>
      </div>
      {pending !== null && (
        <ExportPassphrase
          action={pending}
          createdAt={keySummary.createdAt}
          setState={setState}
          onCancel={() => setPending(null)}
          onDone={(result) => {
            setPending(null);
            if ('exportText' in result) setQrText(result.exportText);
            else setCopied(true);
          }}
        />
      )}
      {copied && (
        <p class="done" role="status" style={{ marginTop: '16px' }}>
          <CheckCircleIcon size={14} />
          <span>Encrypted key copied. The clipboard will be cleared in {CLEAR_DELAY_SECONDS} seconds.</span>
        </p>
      )}
      {qrText !== null && (
        <div class="scrim">
          <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="key-qr-title">
            <h2 id="key-qr-title">Key QR Code</h2>
            <KeyQrCode text={qrText} label={`QR code of the encrypted key ${formatKeyId(keySummary.createdAt)}`} />
            <p>Anyone who scans this code gets the passphrase-encrypted key. The passphrase is still required to use it.</p>
            <div class="dialog-actions">
              <button type="button" class="text-btn" autofocus onClick={() => setQrText(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      <div class="divider" />
      <KeyBackupStatus overview={overview} createdAt={keySummary.createdAt} setState={setState} />
      <Copyright />
    </section>
  );
}

/**
 * Android's mandatory local backup after creating a key (`LocalKeyBackupExportScreen`
 * and `LocalKeyBackupConfirmScreen`). The app shows it, and nothing else,
 * until the user pastes the saved copy back, so a new key is never used
 * before a copy exists outside this browser. Step 1 copies the export (no
 * passphrase, as Android's notes export) instead of Android's share sheet.
 */
function LocalKeyBackup({ keySummary, onDone, setState }: { keySummary: KeySummary; onDone: () => void; setState: (state: VaultState) => void }) {
  const [step, setStep] = useState<'export' | 'confirm'>('export');
  const [keyText, setKeyText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [clipboardNotice, setClipboardNotice] = useState(false);
  const [busy, setBusy] = useState(false);

  const fail = (response: Awaited<ReturnType<typeof send>>, fallback: string) => {
    if (!response.ok && 'failure' in response) {
      setState(response.state);
      setError(describeFailure(response.failure));
    } else setError(fallback);
  };

  if (step === 'export') {
    return (
      <section class="screen">
        <Nav />
        <Hero art="clipboard" title="Export Key">
          Copy this key's encrypted OpenSSH private key and save it in a trusted notes app or password manager. This is required
          before continuing.
        </Hero>
        <div class="body">
          <KeyCard keySummary={keySummary} />
          <p class="status-line">The clipboard is cleared {CLEAR_DELAY_SECONDS} seconds after copying.</p>
          {error && <Warning>{error}</Warning>}
        </div>
        <div class="bottom">
        <button
          type="button"
          class="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const response = await send({ type: 'copy-key-for-local-backup', createdAt: keySummary.createdAt });
              if (response.ok) setStep('confirm');
              else fail(response, 'Vault could not copy the key to the clipboard. Try again.');
            } finally {
              setBusy(false);
            }
          }}
        >
          Copy Key
        </button>
        </div>
      </section>
    );
  }

  return (
    <form
      class="screen"
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
          const response = await send({ type: 'confirm-local-backup', createdAt: keySummary.createdAt, keyText });
          if (response.ok) {
            setKeyText('');
            onDone();
          } else fail(response, 'Vault cannot verify the saved key right now. Try again.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Nav
        onBack={() => {
          setError(null);
          setStep('export');
        }}
        backDisabled={busy}
      />
      <Hero art="clipboard" title="Confirm Backup">
        Copy the saved key back from where you saved it, then paste it below so Vault can confirm you kept it.
      </Hero>
      <div class="body">
        <div class="field">
          <label for="saved-key">Saved key</label>
          <textarea
            id="saved-key"
            rows={8}
            spellcheck={false}
            autocomplete="off"
            value={keyText}
            disabled={busy}
            onInput={(event) => setKeyText((event.target as HTMLTextAreaElement).value)}
            onPaste={() => {
              // Let the paste land in the field, then clear the clipboard, as Android does.
              void clearClipboard().then((cleared) => setClipboardNotice(!cleared));
            }}
          />
        </div>
        {clipboardNotice && <p class="notice">Vault could not clear the clipboard. Clear it yourself when you are done.</p>}
        {error && <Warning>{error}</Warning>}
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={busy}>
          {busy ? 'Confirming…' : 'Confirm'}
        </button>
      </div>
    </form>
  );
}

function NewKey({ onCreated, onCancel, setState }: { onCreated: (key: KeySummary) => void; onCancel: () => void; setState: (state: VaultState) => void }) {
  const [passphrase, setPassphrase] = useState('');
  const [keyName, setKeyName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: Event) => {
    event.preventDefault();
    if (busy) return; // no second bcrypt run from a double click
    setBusy(true);
    setError(null);
    try {
      const response = await send({ type: 'create-key', keyName, passphrase });
      if (response.ok && 'key' in response) {
        onCreated(response.key);
        return;
      }
      if (!response.ok && 'failure' in response) {
        setState(response.state);
        setError(describeFailure(response.failure));
      } else {
        setError('Could not create key. Try again.');
      }
    } finally {
      // The passphrase is only needed for this one request.
      setPassphrase('');
      setBusy(false);
    }
  };

  return (
    <form class="screen" onSubmit={submit}>
      <Nav onBack={onCancel} backDisabled={busy} />
      <h1 class="page-title">Create New Key</h1>
      <p class="lead" style={{ margin: '10px auto 0' }}>
        The new key is protected by your VaultKey passphrase.
      </p>
      <div class="body">
        <PasswordField
          id="new-key-passphrase"
          label="VaultKey Passphrase"
          value={passphrase}
          disabled={busy}
          autofocus
          onInput={setPassphrase}
        />
        <div class="field">
          <label for="new-key-name">Key Name</label>
          <input
            id="new-key-name"
            type="text"
            autocomplete="off"
            maxLength={MAX_KEY_NAME_LENGTH * 2}
            value={keyName}
            disabled={busy}
            aria-describedby="new-key-name-hint"
            onInput={(event) => setKeyName((event.target as HTMLInputElement).value)}
          />
          <p id="new-key-name-hint" class="hint">
            {MIN_KEY_NAME_LENGTH}-{MAX_KEY_NAME_LENGTH} characters
          </p>
        </div>
        {error && <Warning>{error}</Warning>}
      </div>
      <div class="bottom">
        <button type="submit" class="btn" disabled={busy}>
          {busy ? 'Creating…' : 'Create Key'}
        </button>
      </div>
    </form>
  );
}

/**
 * Settings, from the Keys gear: the way to the Backups screen, Lock, and what
 * this browser holds. The Android app's other settings (KDF rounds, Secret
 * Combinations) are not part of the extension yet, so they are not shown.
 */
function Settings({
  fingerprint,
  onBack,
  onBackups,
  setState,
}: {
  fingerprint: string;
  onBack: () => void;
  onBackups: () => void;
  setState: (state: VaultState) => void;
}) {
  return (
    <section class="screen">
      <Nav title="Settings" onBack={onBack} />
      <p class="section-label" style={{ marginTop: 0 }}>
        Vault
      </p>
      <div class="group">
        <button type="button" class="row-btn" onClick={onBackups}>
          <span class="row-text">
            <span class="row-title">Backups</span>
            <span class="row-sub">VaultKey and key copies on the Nostr relays and Brave Sync servers</span>
          </span>
          <ChevronRightIcon />
        </button>
      </div>
      <p class="section-label">This Browser</p>
      <div class="group">
        <button
          type="button"
          class="row-btn"
          onClick={async () => {
            const response = await send({ type: 'lock' });
            if (response.ok) setState(response.state);
          }}
        >
          <span class="row-text">
            <span class="row-title">Lock Vault</span>
            <span class="row-sub">Ask for the VaultKey passphrase again</span>
          </span>
          <ChevronRightIcon />
        </button>
      </div>
      <p class="about">
        Vault Key <code>{fingerprint}</code>. Vault locks after 5 minutes without use, and when the browser closes.
      </p>
      <div class="bottom">
        <Copyright />
      </div>
    </section>
  );
}

export function Keys({ fingerprint, setState }: { fingerprint: string; setState: (state: VaultState) => void }) {
  const [view, setView] = useState<View>({ name: 'list' });
  const [keyList, setKeyList] = useState<KeyList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    const response = await send({ type: 'list-keys' });
    if (response.ok && 'keyList' in response) {
      setKeyList(response.keyList);
      setError(null);
    } else if (!response.ok && 'failure' in response) {
      setState(response.state);
    } else {
      setError('Could not load your keys. Reload the page to try again.');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);
  // A backup run can restore keys, so the list is read again whenever backups change.
  const overview = useBackupOverview(setState, () => void refresh());

  // Android's RootScreen: an owed local backup takes over the app until it is confirmed.
  const owed = keyList?.pendingLocalBackup[0];
  const owedKey = owed === undefined ? undefined : keyList?.keys.find((key) => key.createdAt === owed);
  if (owedKey) {
    return (
      <LocalKeyBackup
        key={owedKey.createdAt}
        keySummary={owedKey}
        setState={setState}
        onDone={() => {
          setView({ name: 'details', createdAt: owedKey.createdAt });
          void refresh();
        }}
      />
    );
  }

  if (view.name === 'create') {
    return (
      <NewKey
        setState={setState}
        onCancel={() => setView({ name: 'list' })}
        onCreated={(key) => {
          void refresh();
          setView({ name: 'details', createdAt: key.createdAt });
        }}
      />
    );
  }

  if (view.name === 'backups') {
    return <Backups overview={overview} setState={setState} onBack={() => setView({ name: 'list' })} />;
  }

  if (view.name === 'settings') {
    return (
      <Settings
        fingerprint={fingerprint}
        setState={setState}
        onBack={() => setView({ name: 'list' })}
        onBackups={() => setView({ name: 'backups' })}
      />
    );
  }

  const selected = view.name === 'details' ? keyList?.keys.find((key) => key.createdAt === view.createdAt) : undefined;
  if (view.name === 'details') {
    if (selected) {
      return <KeyDetails key={selected.createdAt} keySummary={selected} overview={overview} setState={setState} onBack={() => setView({ name: 'list' })} />;
    }
    if (keyList !== null) {
      return (
        <section class="screen">
          <Nav title="Key Details" onBack={() => setView({ name: 'list' })} />
          <Warning>Key not found</Warning>
        </section>
      );
    }
  }

  const sorted = keyList === null ? [] : [...keyList.keys].reverse();
  const lock = async () => {
    const response = await send({ type: 'lock' });
    if (response.ok) setState(response.state);
  };

  return (
    <section class="screen">
      <Nav
        title="Keys"
        start={
          <button type="button" class="link" onClick={lock}>
            <LockIcon />
            Lock
          </button>
        }
        end={
          <button type="button" class="icon-btn" aria-label="Settings" onClick={() => setView({ name: 'settings' })}>
            <GearIcon />
          </button>
        }
      />
      <div class="key-list">
        <BackupStrip overview={overview} onOpen={() => setView({ name: 'backups' })} />
        {keyList !== null && !keyList.canCreate && (
          <p class="notice">Your Vault Key is not backed up yet. Keys can be created once its backup is complete.</p>
        )}
        {error && <Warning>{error}</Warning>}
        {keyList === null && error === null && <p class="loading">Loading…</p>}
        {keyList !== null && keyList.keys.length === 0 && (
          <div class="empty">
            <strong>No keys yet</strong>
            <span>Create a key to get started.</span>
          </div>
        )}
        {groupByMonth(sorted).map((group) => (
          <section class="key-group" key={group.month}>
            <h2 class="month">{group.month}</h2>
            <ul>
              {group.keys.map((key) => (
                <li key={key.createdAt}>
                  <KeyCard keySummary={key} onOpen={() => setView({ name: 'details', createdAt: key.createdAt })} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {keyList !== null && keyList.unreadable > 0 && (
          <Warning alert={false}>
            {keyList.unreadable === 1 ? '1 stored key could not be read.' : `${keyList.unreadable} stored keys could not be read.`}
          </Warning>
        )}
      </div>
      <div class="fab-zone" />
      <button type="button" class="btn fab" disabled={keyList === null || !keyList.canCreate} onClick={() => setView({ name: 'create' })}>
        <PlusIcon />
        Create New Key
      </button>
    </section>
  );
}
