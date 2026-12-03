/**
 * The part of `chrome.storage.StorageArea` the extension uses.
 *
 * Code that touches storage takes this interface instead of `chrome.storage`
 * directly, so unit tests can pass an in-memory area and run in Node without a
 * browser. `chrome.storage.local` and `chrome.storage.session` satisfy it as-is.
 */
export interface StorageArea {
  /** `null` reads every stored item, as in `chrome.storage`. */
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear(): Promise<void>;
}

/**
 * In-memory `StorageArea` for tests.
 *
 * Values are copied with `structuredClone` on the way in and out, so callers
 * cannot mutate stored data through a reference, matching how Chrome
 * serializes values.
 */
export class MemoryStorageArea implements StorageArea {
  readonly data = new Map<string, unknown>();

  async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = {};
    for (const key of keys === null ? [...this.data.keys()] : typeof keys === 'string' ? [keys] : keys) {
      if (this.data.has(key)) result[key] = structuredClone(this.data.get(key));
    }
    return result;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.data.set(key, structuredClone(value));
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const key of typeof keys === 'string' ? [keys] : keys) this.data.delete(key);
  }

  async clear(): Promise<void> {
    this.data.clear();
  }
}
