/**
 * The unlocked app: the associated key list, key details, and Create New Key.
 *
 * Follows Android's `KeysListScreen`, `KeyCard`, `KeyDetailScreen`,
 * `NewKeyScreen` and `LocalKeyBackupScreen` (`ui/keys/`, `ui/newkey/` in
 * `vault-kotlin`). The list and details show public values only. The
 * encrypted export reaches the page only to draw its QR code, after the
 * passphrase check, and is dropped when the code is closed; clipboard copies
 * are made by the worker, so their text never reaches the page.
 */
import { useEffect, useState } from 'preact/hooks';
import type { BackupOverview, KeyList, KeySummary, VaultState } from '../../messages.js';
import { MAX_KEY_NAME_LENGTH, MIN_KEY_NAME_LENGTH } from '../../keys/key-name.js';
import { formatKeyCreatedAt } from '../../keys/export-text.js';
import { clearClipboard, describeFailure, send } from '../shared/client.js';
import { Backups, BackupSummary, KeyBackupStatus, keyBackupSummary, useBackupOverview } from './backups.js';
import { KeyQrCode } from './key-qr.js';

type View = { name: 'list' } | { name: 'details'; createdAt: number } | { name: 'create' } | { name: 'backups' };

/** Android's `keyIdChunks`: the creation ID in groups of four digits. */
export function formatKeyId(createdAt: number): string {
  return String(createdAt).match(/.{1,4}/g)!.join(' ');
}

/** Android's `formatKeyCreatedAt` ("EEEE, MMM d, yyyy h:mm a"), the same text the export writes. */
const formatCreatedAt = (createdAt: number) => formatKeyCreatedAt(createdAt);

/** Android's `formatKeyCreatedDate` ("MMM d, yyyy"), for the compact list. */
function formatCreatedDate(createdAt: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(
    new Date(Math.floor(createdAt / 1000)),
  );
}

function KeyCard({
  keySummary,
  dateOnly,
  onOpen,
  backup,
}: {
  keySummary: KeySummary;
  dateOnly?: boolean;
  onOpen?: () => void;
  /** One line about the key's remote copies, on the list. */
  backup?: string;
}) {
  // A restored key without a name shows no name at all, never an identifier
  // in its place (Android's `keyCardIdentity`).
  const name = keySummary.keyName?.trim() ?? '';
  const body = (
    <>
      <span class="key-name">{name}</span>
      <span class="key-id">{formatKeyId(keySummary.createdAt)}</span>
      <span class="muted key-date">
        Created on {dateOnly ? formatCreatedDate(keySummary.createdAt) : formatCreatedAt(keySummary.createdAt)}
      </span>
      {backup && <span class="muted key-backup">{backup}</span>}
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

/** A public value with a copy button. Public data needs no clipboard clearing. */
function CopyableValue({ label, value }: { label: string; value: string | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <div class="copyable">
      <code>{value ?? 'Unavailable'}</code>
      {value !== null && (
        <button
          type="button"
          class="secondary"
          aria-label={`Copy ${label}`}
          onClick={async () => {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      )}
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
    <form class="card inset" onSubmit={submit}>
      <h3>Confirm passphrase</h3>
      <p class="muted">
        {action === 'qr'
          ? 'Re-enter the passphrase that protects this key before showing its encrypted key as a QR code.'
          : 'Re-enter the passphrase that protects this key before exporting its encrypted key.'}
      </p>
      <label for="export-passphrase">VaultKey Passphrase</label>
      <input
        id="export-passphrase"
        type="password"
        autocomplete="off"
        autofocus
        value={passphrase}
        disabled={busy}
        onInput={(event) => setPassphrase((event.target as HTMLInputElement).value)}
      />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Verifying…' : 'Confirm'}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={onCancel}>
          Cancel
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
  // Set only after the passphrase check, and dropped on Close.
  const [qrText, setQrText] = useState<string | null>(null);

  const start = (action: ExportAction) => {
    setCopied(false);
    setQrText(null);
    setPending(action);
  };

  return (
    <section class="card">
      <h2>Key Details</h2>
      <KeyCard keySummary={keySummary} />
      <h3>SSH public key</h3>
      <CopyableValue label="SSH public key" value={keySummary.publicKey} />
      <h3>SSH key fingerprint</h3>
      <CopyableValue label="SSH key fingerprint" value={keySummary.fingerprint} />
      <p class="muted">KDF rounds: {keySummary.rounds ?? 'Unavailable'}</p>
      <div class="actions">
        <button type="button" onClick={() => start('clipboard')}>
          Export Key to Clipboard
        </button>
        <button type="button" onClick={() => start('qr')}>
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
        <p class="success" role="status">
          Encrypted key copied. The clipboard will be cleared in {CLEAR_DELAY_SECONDS} seconds.
        </p>
      )}
      {qrText !== null && (
        <div class="card inset">
          <h3>Key QR code</h3>
          <KeyQrCode text={qrText} label={`QR code of the encrypted key ${formatKeyId(keySummary.createdAt)}`} />
          <p class="muted">Anyone who scans this code gets the passphrase-encrypted key. The passphrase is still required to use it.</p>
          <button type="button" class="secondary" onClick={() => setQrText(null)}>
            Close
          </button>
        </div>
      )}
      <KeyBackupStatus overview={overview} createdAt={keySummary.createdAt} setState={setState} />
      <button type="button" class="secondary" onClick={onBack}>
        Back
      </button>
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
      <section class="card">
        <h2>Export Key</h2>
        <KeyCard keySummary={keySummary} />
        <p>
          Copy this key's encrypted OpenSSH private key and save it in a trusted notes app or password manager. This is required before
          continuing.
        </p>
        <p class="muted">The clipboard is cleared {CLEAR_DELAY_SECONDS} seconds after copying.</p>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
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
      </section>
    );
  }

  return (
    <form
      class="card"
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
      <h2>Confirm Backup</h2>
      <p>Copy the saved key back from where you saved it, then paste it below so Vault can confirm you kept it.</p>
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
      {clipboardNotice && <p class="muted">Vault could not clear the clipboard. Clear it yourself when you are done.</p>}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Confirming…' : 'Confirm'}
        </button>
        <button
          type="button"
          class="secondary"
          disabled={busy}
          onClick={() => {
            setError(null);
            setStep('export');
          }}
        >
          Back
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
    <form class="card" onSubmit={submit}>
      <h2>Create New Key</h2>
      <p class="muted">The new key is protected by your Vault Key passphrase.</p>
      <label for="new-key-passphrase">VaultKey Passphrase</label>
      <input
        id="new-key-passphrase"
        type="password"
        autocomplete="off"
        autofocus
        value={passphrase}
        disabled={busy}
        onInput={(event) => setPassphrase((event.target as HTMLInputElement).value)}
      />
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
      <p id="new-key-name-hint" class="muted">
        {MIN_KEY_NAME_LENGTH}-{MAX_KEY_NAME_LENGTH} characters
      </p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create Key'}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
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

  if (view.name === 'details') {
    const found = keyList?.keys.find((key) => key.createdAt === view.createdAt);
    if (found) return <KeyDetails keySummary={found} overview={overview} setState={setState} onBack={() => setView({ name: 'list' })} />;
    if (keyList !== null) {
      return (
        <section class="card">
          <h2>Key Details</h2>
          <p class="error">Key not found</p>
          <button type="button" class="secondary" onClick={() => setView({ name: 'list' })}>
            Back
          </button>
        </section>
      );
    }
  }

  return (
    <section class="card">
      <div class="title-row">
        <h2>Keys</h2>
        <button
          type="button"
          class="secondary"
          onClick={async () => {
            const response = await send({ type: 'lock' });
            if (response.ok) setState(response.state);
          }}
        >
          Lock
        </button>
      </div>
      <p class="muted">
        Vault Key <code>{fingerprint}</code>. Locks after 5 minutes without use, and when the browser closes.
      </p>
      <BackupSummary overview={overview} onOpen={() => setView({ name: 'backups' })} />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {keyList === null && error === null && <p class="muted">Loading…</p>}
      {keyList !== null && keyList.keys.length === 0 && (
        <div>
          <p>No keys yet</p>
          <p class="muted">Create a key to get started.</p>
        </div>
      )}
      {keyList !== null && keyList.keys.length > 0 && (
        <ul class="key-list">
          {[...keyList.keys].reverse().map((key) => (
            <li key={key.createdAt}>
              <KeyCard
                keySummary={key}
                dateOnly
                backup={overview === null ? undefined : keyBackupSummary(overview, key.createdAt)}
                onOpen={() => setView({ name: 'details', createdAt: key.createdAt })}
              />
            </li>
          ))}
        </ul>
      )}
      {keyList !== null && keyList.unreadable > 0 && (
        <p class="error">
          {keyList.unreadable === 1 ? '1 stored key could not be read.' : `${keyList.unreadable} stored keys could not be read.`}
        </p>
      )}
      {keyList !== null && (
        <>
          <button type="button" disabled={!keyList.canCreate} onClick={() => setView({ name: 'create' })}>
            Create New Key
          </button>
          {!keyList.canCreate && (
            <p class="muted">Your Vault Key is not backed up yet. Keys can be created once its backup is complete.</p>
          )}
        </>
      )}
    </section>
  );
}
