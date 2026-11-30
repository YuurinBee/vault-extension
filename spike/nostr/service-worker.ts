/**
 * M0 Nostr spike service worker. Throwaway code: it proves two things before
 * the real extension is built, and nothing here is meant to survive into M1.
 *
 * 1. Interoperability: from inside an MV3 service worker, read the Vault
 *    backups that Android wrote to the production relays, using the shared
 *    reader in `src/backup/nostr-backup-reader.ts`.
 * 2. Worker lifetime (plan risk "Service-worker lifetime"): Chrome stops an
 *    idle worker after about 30 s. The page sends the request and does not
 *    wait on it, so nothing but the run itself keeps the worker alive. Every log
 *    entry carries this worker instance's random ID. With an idle gap of 30 s or
 *    more between relays, a run that is cut off shows up as a log that stops,
 *    or as a "worker started" entry with a new ID and no result.
 *
 * Read-only: nothing is written to any relay. Secrets stay in this worker's
 * memory for the run; only public data reaches storage or the page.
 */
import {
  DEFAULT_BACKUP_RELAYS,
  readWithVaultKey,
  recoverWithSecretCombinations,
} from '../../src/backup/nostr-backup-reader.js';
import { LOG_KEY, RESULT_KEY, type LogEntry, type StartRunMessage } from './protocol.js';

const workerId = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
let running = false;

// Storage writes are chained so log entries from overlapping calls are not lost.
let logQueue: Promise<void> = Promise.resolve();
function log(message: string): void {
  const entry: LogEntry = { at: Date.now(), workerId, message };
  console.log(`[${workerId}] ${message}`);
  logQueue = logQueue.then(async () => {
    const stored = (await chrome.storage.session.get(LOG_KEY))[LOG_KEY] as LogEntry[] | undefined;
    await chrome.storage.session.set({ [LOG_KEY]: [...(stored ?? []), entry] });
  });
}

log('Service worker started');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(request: StartRunMessage): Promise<void> {
  const started = Date.now();
  log(`Run started: ${request.mode}, idle gap ${request.idleGapSeconds} s, relays ${DEFAULT_BACKUP_RELAYS.join(', ')}`);
  const results = [];
  try {
    // One relay at a time, so the idle gap can sit between them.
    for (const [index, relay] of DEFAULT_BACKUP_RELAYS.entries()) {
      if (index > 0 && request.idleGapSeconds > 0) {
        // Fully silent: no network and no extension API calls (each one,
        // including the storage write in `log`, resets Chrome's idle timer).
        log(`Idling ${request.idleGapSeconds} s with no network traffic or extension API calls…`);
        await sleep(request.idleGapSeconds * 1000);
        log('Idle gap over; worker still alive');
      }
      const options = { relays: [relay], log };
      results.push(
        request.mode === 'vault-key'
          ? await readWithVaultKey(request.secretInput, request.passphrase, options)
          : await recoverWithSecretCombinations(request.secretInput, request.passphrase, options),
      );
    }
    await chrome.storage.session.set({
      [RESULT_KEY]: { workerId, finishedAt: Date.now(), elapsedMs: Date.now() - started, mode: request.mode, results },
    });
    log(`Run finished in ${Date.now() - started} ms`);
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    await chrome.storage.session.set({ [RESULT_KEY]: { workerId, finishedAt: Date.now(), error: message } });
    log(`Run failed: ${message}`);
  } finally {
    running = false;
  }
}

chrome.runtime.onMessage.addListener((message: StartRunMessage, _sender, sendResponse) => {
  if (message?.type !== 'start-run') return;
  if (running) {
    sendResponse({ accepted: false, reason: 'A run is already in progress' });
    return;
  }
  running = true;
  // Reply straight away so the open message channel does not extend the
  // worker's lifetime; the run then lives or dies on its own activity.
  sendResponse({ accepted: true, workerId });
  void chrome.storage.session.remove(RESULT_KEY).then(() => run(message));
});

const openSpikePage = () => void chrome.tabs.create({ url: chrome.runtime.getURL('spike.html') });
chrome.action.onClicked.addListener(openSpikePage);
chrome.runtime.onInstalled.addListener(openSpikePage);
