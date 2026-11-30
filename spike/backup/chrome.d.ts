/**
 * The few `chrome.*` APIs the spike uses, typed by hand so the throwaway
 * spike does not add `@types/chrome` to the dependency tree.
 */
declare namespace chrome {
  namespace runtime {
    function getURL(path: string): string;
    function sendMessage<T = unknown>(message: unknown): Promise<T>;
    const onMessage: {
      addListener(
        callback: (message: any, sender: unknown, sendResponse: (response?: unknown) => void) => boolean | void,
      ): void;
    };
    const onInstalled: { addListener(callback: () => void): void };
  }
  namespace action {
    const onClicked: { addListener(callback: () => void): void };
  }
  namespace tabs {
    function create(options: { url: string }): Promise<unknown>;
  }
  namespace storage {
    interface StorageArea {
      get(keys: string | string[] | null): Promise<Record<string, any>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const session: StorageArea;
    const onChanged: {
      addListener(callback: (changes: Record<string, { newValue?: any }>, areaName: string) => void): void;
    };
  }
}
