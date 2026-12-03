/**
 * A fake Brave Sync (litesync) server for tests, speaking the protobuf
 * protocol through a stubbed `fetch`, with field numbers taken from Android's
 * `bravesync/proto/SyncMessages.kt`. It stores committed entities, answers
 * GET_UPDATES by data type, and records every commit so tests can inspect the
 * exact entity bytes a client sent.
 */
import { allBytesOf, bytesOf, fields, message, varintOf, type Writer } from './proto-wire.js';

export const PASSWORD_TYPE_ID = 45_873;
export const NIGORI_TYPE_ID = 47_745;
const CONTENTS_COMMIT = 1n;
const CONTENTS_GET_UPDATES = 2n;

/** The data type an entity's specifics belong to (the specifics field number). */
function dataTypeOf(entity: Uint8Array): number | undefined {
  const specifics = bytesOf(fields(entity), 21);
  return specifics ? fields(specifics)[0]?.number : undefined;
}

/** Rewrites id (1) and version (4) as a server does on commit; other fields kept. */
function withServerIdentity(entity: Uint8Array, id: string, version: number): Uint8Array {
  return message((w) => {
    w.string(1, id);
    w.varint(4, version);
    for (const field of fields(entity)) {
      if (field.number === 1 || field.number === 4) continue;
      if (field.varint !== undefined) w.varint(field.number, field.varint);
      else if (field.bytes !== undefined) w.bytes(field.number, field.bytes);
    }
  });
}

export class FakeBraveServer {
  readonly entities: Uint8Array[] = [];
  /** Every entity received in a commit, in order, exactly as sent. */
  readonly committed: Uint8Array[] = [];
  requests = 0;
  /** Set to make the next requests fail with an HTTP error. */
  failWith: number | null = null;
  /** When true, commits are acknowledged but not stored. */
  dropCommits = false;

  /** Pre-stores an entity, e.g. one built the way Android builds it. */
  store(entity: Uint8Array): void {
    this.entities.push(withServerIdentity(entity, `seed-${this.entities.length}`, 1));
  }

  readonly fetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    this.requests++;
    if (this.failWith !== null) return new Response('unavailable', { status: this.failWith });
    const request = fields(new Uint8Array(init!.body as ArrayBuffer | Uint8Array));
    const contents = varintOf(request, 3);
    let body: Uint8Array;
    if (contents === CONTENTS_GET_UPDATES) {
      const marker = bytesOf(fields(bytesOf(request, 5)!), 6)!;
      const wanted = Number(varintOf(fields(marker), 1));
      const matching = this.entities.filter((entity) => dataTypeOf(entity) === wanted);
      body = message((w) => {
        w.bytes(2, message((g) => matching.forEach((entity) => g.bytes(1, entity))));
        w.varint(4, 0);
      });
    } else if (contents === CONTENTS_COMMIT) {
      const sent = allBytesOf(fields(bytesOf(request, 4)!), 1);
      const results: Array<(w: Writer) => void> = [];
      for (const entity of sent) {
        this.committed.push(entity);
        const id = `server-${this.committed.length}`;
        if (!this.dropCommits) this.entities.push(withServerIdentity(entity, id, 1));
        results.push((w) => {
          w.varint(2, 1); // SUCCESS
          w.string(3, id);
          w.varint(6, 1);
        });
      }
      body = message((w) => {
        // CommitResponse.EntryResponse is a proto2 group (field 1).
        w.bytes(1, message((c) => results.forEach((write) => c.group(1, write))));
        w.varint(4, 0);
      });
    } else {
      return new Response('bad request', { status: 400 });
    }
    // A copy with a plain ArrayBuffer, which is what the DOM `BodyInit` type accepts.
    return new Response(new Uint8Array(body).buffer, { status: 200 });
  };
}
