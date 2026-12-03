/**
 * Fixtures for associated-key backup tests: cheap containers, and in-memory
 * relays and Brave Sync servers that behave like the real ones where the
 * engine depends on it (relays keep the newest record per author, kind and
 * `d` tag; Brave lists what was committed).
 */
import { marshalOpenSSHEd25519Key } from 'meltify-ts';
import type { Event } from 'nostr-tools/pure';
import type { SourceTransport } from '../../src/backup/key-backup-sources.js';
import type { BravePasswordEntry } from '../../src/brave/backup-records.js';
import type { RelayFetchOptions } from '../../src/nostr/relay-fetch.js';
import type { RelayPublishOptions } from '../../src/nostr/relay-publish.js';
import { validateEncryptedKeyText } from '../../src/onboarding/imported-key.js';

/**
 * A structurally valid encrypted key declaring 128 rounds, made without
 * running bcrypt at 128 (2 s each in Node): marshalled at 1 round, then the
 * rounds field is set to 128. It does not decrypt, which is fine because
 * tests inject the passphrase check. Distinct per `seedByte`.
 */
export function fixtureContainer(seedByte: number): string {
  const body = marshalOpenSSHEd25519Key(new Uint8Array(32).fill(seedByte), 'fixture', { rounds: 1, comment: 'fixture' }).keyBodyB64;
  const der = Buffer.from(body, 'base64');
  let offset = 'openssh-key-v1\0'.length;
  const skipString = () => {
    const length = der.readUInt32BE(offset);
    offset += 4 + length;
    return offset - length;
  };
  skipString(); // cipher
  skipString(); // kdf
  offset += 4; // kdf options length
  skipString(); // salt
  der.writeUInt32BE(128, offset);
  const container = der.toString('base64');
  const checked = validateEncryptedKeyText(container);
  if (!checked.ok || checked.container !== container) throw new Error('fixture container is not valid');
  return container;
}

export interface Failures {
  index?: boolean;
  write?: boolean;
  /** Acknowledge writes without storing them. */
  dropWrites?: boolean;
}

/** In-memory relays and Brave Sync servers behind a `SourceTransport`. */
export class FakeSources {
  readonly relays = new Map<string, Event[]>();
  readonly brave = new Map<string, BravePasswordEntry[]>();
  readonly failures = new Map<string, Failures>();
  readonly calls: Array<{ op: 'index' | 'write'; endpoint: string; id?: string }> = [];
  private version = 0n;

  fail(endpoint: string, failures: Failures): void {
    this.failures.set(endpoint, failures);
  }

  /** Stores a record as if another device had written it. */
  seedRelay(url: string, event: Event): void {
    const kept = (this.relays.get(url) ?? []).filter((e) => !(e.pubkey === event.pubkey && e.kind === event.kind && dTag(e) === dTag(event)));
    this.relays.set(url, [...kept, event]);
  }

  seedBrave(endpoint: string, entry: Omit<BravePasswordEntry, 'version'>): void {
    this.version += 1n;
    this.brave.set(endpoint, [...(this.brave.get(endpoint) ?? []), { ...entry, version: this.version }]);
  }

  readonly transport: SourceTransport = {
    fetchRelay: async ({ url, authors, kind }: RelayFetchOptions) => {
      this.calls.push({ op: 'index', endpoint: url });
      if (this.failures.get(url)?.index) throw new Error('relay index failed');
      return (this.relays.get(url) ?? []).filter((e) => e.kind === kind && authors.includes(e.pubkey));
    },
    publishRelay: async ({ url, event }: RelayPublishOptions) => {
      this.calls.push({ op: 'write', endpoint: url, id: dTag(event) });
      if (this.failures.get(url)?.write) throw new Error('relay write failed');
      if (!this.failures.get(url)?.dropWrites) this.seedRelay(url, JSON.parse(JSON.stringify(event)) as Event);
    },
    listBrave: async (endpoint) => {
      this.calls.push({ op: 'index', endpoint });
      if (this.failures.get(endpoint)?.index) throw new Error('brave list failed');
      return { chainInitialized: true, passwords: (this.brave.get(endpoint) ?? []) as never, decryptionFailures: 0 };
    },
    writeBrave: async ({ endpoint, url, username, password, note }) => {
      this.calls.push({ op: 'write', endpoint, id: username });
      if (this.failures.get(endpoint)?.write) throw new Error('brave write failed');
      if (!this.failures.get(endpoint)?.dropWrites) {
        this.seedBrave(endpoint, { origin: url, username, password, notes: note === undefined ? [] : [{ value: note }] });
      }
    },
  };

  writes(): Array<{ endpoint: string; id?: string }> {
    return this.calls.filter((c) => c.op === 'write').map(({ endpoint, id }) => ({ endpoint, id }));
  }
}

function dTag(event: Event): string | undefined {
  return event.tags.find((tag) => tag[0] === 'd')?.[1];
}
