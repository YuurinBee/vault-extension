/**
 * Spike page: sends one start message and then only watches
 * `chrome.storage.session`. It holds no port open to the worker, so the page
 * cannot keep the worker alive by itself.
 */
import { LOG_KEY, RESULT_KEY, type LogEntry, type SpikeMode, type StartRunMessage } from './protocol.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const logView = $<HTMLPreElement>('log');
const resultView = $<HTMLPreElement>('result');

function renderLog(entries: LogEntry[] = []): void {
  let previousWorker: string | null = null;
  logView.replaceChildren(
    ...entries.map((entry) => {
      const line = document.createElement('div');
      const time = new Date(entry.at).toISOString().slice(11, 23);
      line.textContent = `${time} [${entry.workerId}] ${entry.message}`;
      // A new worker ID mid-log means Chrome stopped and restarted the worker.
      if (previousWorker !== null && entry.workerId !== previousWorker) line.className = 'worker-change';
      previousWorker = entry.workerId;
      return line;
    }),
  );
}

function renderResult(result: unknown): void {
  resultView.textContent = result === undefined ? '(none yet)' : JSON.stringify(result, null, 2);
}

async function refresh(): Promise<void> {
  const stored = await chrome.storage.session.get([LOG_KEY, RESULT_KEY]);
  renderLog(stored[LOG_KEY] as LogEntry[] | undefined);
  renderResult(stored[RESULT_KEY]);
}

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'session') void refresh();
});

$<HTMLFormElement>('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const mode = (document.querySelector('input[name="mode"]:checked') as HTMLInputElement).value as SpikeMode;
  const secret = $<HTMLTextAreaElement>('secret');
  const passphrase = $<HTMLInputElement>('passphrase');
  const message: StartRunMessage = {
    type: 'start-run',
    mode,
    secretInput: secret.value,
    passphrase: passphrase.value,
    idleGapSeconds: Number($<HTMLInputElement>('gap').value) || 0,
  };
  // Clear the inputs: the worker holds its own copy for the run.
  passphrase.value = '';
  secret.value = '';
  const reply = await chrome.runtime.sendMessage<StartRunMessage, { accepted: boolean; reason?: string }>(message);
  if (!reply?.accepted) alert(reply?.reason ?? 'The worker did not accept the run');
});

$<HTMLButtonElement>('clear').addEventListener('click', async () => {
  await chrome.storage.session.remove([LOG_KEY, RESULT_KEY]);
  await refresh();
});

void refresh();
