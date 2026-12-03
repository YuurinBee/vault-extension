/**
 * A minimal protobuf wire reader and writer for tests, modelled on Android's
 * `bravesync/proto/ProtoWire.kt`. It reads messages field by field, as
 * Android's readers do, so tests can check bytes the way Android parses them
 * without going through brave-sync-ts's own generated schema.
 */

export interface Field {
  number: number;
  wireType: number;
  varint?: bigint;
  bytes?: Uint8Array;
  /** Members of a proto2 group (wire type 3), as in CommitResponse.EntryResponse. */
  group?: Field[];
}

export function fields(payload: Uint8Array): Field[] {
  let offset = 0;
  const readVarint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (offset >= payload.length) throw new Error('Truncated varint');
      const byte = payload[offset++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
    }
  };
  const readField = (): Field | { endGroup: number } => {
    const tag = readVarint();
    const number = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    switch (wireType) {
      case 0:
        return { number, wireType, varint: readVarint() };
      case 1:
        offset += 8;
        return { number, wireType };
      case 2: {
        const length = Number(readVarint());
        if (offset + length > payload.length) throw new Error('Truncated bytes field');
        const bytes = payload.subarray(offset, offset + length);
        offset += length;
        return { number, wireType, bytes };
      }
      case 3: {
        const group: Field[] = [];
        for (;;) {
          const child = readField();
          if ('endGroup' in child) {
            if (child.endGroup !== number) throw new Error('Mismatched end-group');
            return { number, wireType, group };
          }
          group.push(child);
        }
      }
      case 4:
        return { endGroup: number };
      case 5:
        offset += 4;
        return { number, wireType };
      default:
        throw new Error(`Unsupported wire type ${wireType}`);
    }
  };
  const result: Field[] = [];
  while (offset < payload.length) {
    const field = readField();
    if ('endGroup' in field) throw new Error('Unexpected end-group');
    result.push(field);
  }
  return result;
}

const decoder = new TextDecoder();
export const bytesOf = (list: Field[], n: number) => list.find((f) => f.number === n)?.bytes;
export const allBytesOf = (list: Field[], n: number) => list.filter((f) => f.number === n).flatMap((f) => (f.bytes ? [f.bytes] : []));
export const stringOf = (list: Field[], n: number) => {
  const bytes = bytesOf(list, n);
  return bytes === undefined ? undefined : decoder.decode(bytes);
};
export const varintOf = (list: Field[], n: number) => list.find((f) => f.number === n)?.varint;

/** Builds a message: `message((w) => { w.varint(1, 2n); w.string(2, 'x'); })`. */
export function message(build: (writer: Writer) => void): Uint8Array {
  const writer = new Writer();
  build(writer);
  return writer.finish();
}

export class Writer {
  private readonly parts: number[] = [];

  private rawVarint(value: bigint): void {
    let v = value;
    do {
      let byte = Number(v & 0x7fn);
      v >>= 7n;
      if (v > 0n) byte |= 0x80;
      this.parts.push(byte);
    } while (v > 0n);
  }

  private tag(field: number, wireType: number): void {
    this.rawVarint((BigInt(field) << 3n) | BigInt(wireType));
  }

  varint(field: number, value: bigint | number): void {
    this.tag(field, 0);
    this.rawVarint(BigInt(value));
  }

  bytes(field: number, value: Uint8Array): void {
    this.tag(field, 2);
    this.rawVarint(BigInt(value.length));
    this.parts.push(...value);
  }

  string(field: number, value: string): void {
    this.bytes(field, new TextEncoder().encode(value));
  }

  group(field: number, build: (writer: Writer) => void): void {
    this.tag(field, 3);
    build(this);
    this.tag(field, 4);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}
