/**
 * The unlocked app: the associated key list, key details, and Create New Key.
 *
 * Follows Android's `KeysListScreen`, `KeyCard`, `KeyDetailScreen` and
 * `NewKeyScreen` (`ui/keys/`, `ui/newkey/` in `vault-kotlin`). Every key
 * value shown here is public (name, creation ID, public key, fingerprint,
 * work factor); the encrypted container never reaches the page.
 */
import { useEffect, useState } from 'preact/hooks';
import type { KeyList, KeySummary, VaultState } from '../../messages.js';
import { MAX_KEY_NAME_LENGTH, MIN_KEY_NAME_LENGTH } from '../../keys/key-name.js';
import { describeFailure, send } from '../shared/client.js';

type View = { name: 'list' } | { name: 'details'; createdAt: number } | { name: 'create' };

/** Android's `keyIdChunks`: the creation ID in groups of four digits. */
export function formatKeyId(createdAt: number): string {
  return String(createdAt).match(/.{1,4}/g)!.join(' ');
}

/** Android's `formatKeyCreatedAt` ("EEEE, MMM d, yyyy h:mm a") in the browser's locale. */
function formatCreatedAt(createdAt: number): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(Math.floor(createdAt / 1000)));
}

/** Android's `formatKeyCreatedDate` ("MMM d, yyyy"), for the compact list. */
function formatCreatedDate(createdAt: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(
    new Date(Math.floor(createdAt / 1000)),
  );
}

function KeyCard({ keySummary, dateOnly, onOpen }: { keySummary: KeySummary; dateOnly?: boolean; onOpen?: () => void }) {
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

function KeyDetails({ keySummary, onBack }: { keySummary: KeySummary; onBack: () => void }) {
  return (
    <section class="card">
      <h2>Key Details</h2>
      <KeyCard keySummary={keySummary} />
      <h3>SSH public key</h3>
      <CopyableValue label="SSH public key" value={keySummary.publicKey} />
      <h3>SSH key fingerprint</h3>
      <CopyableValue label="SSH key fingerprint" value={keySummary.fingerprint} />
      <p class="muted">KDF rounds: {keySummary.rounds ?? 'Unavailable'}</p>
      <button type="button" class="secondary" onClick={onBack}>
        Back
      </button>
    </section>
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

  if (view.name === 'details') {
    const found = keyList?.keys.find((key) => key.createdAt === view.createdAt);
    if (found) return <KeyDetails keySummary={found} onBack={() => setView({ name: 'list' })} />;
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
              <KeyCard keySummary={key} dateOnly onOpen={() => setView({ name: 'details', createdAt: key.createdAt })} />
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
