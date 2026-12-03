/**
 * Login with QR Code, step 1: scan the Vault Key QR code that the Android app
 * shows (VaultKey → Show VaultKey as QR Code) with this computer's camera.
 *
 * Follows Android's `QrScanner` and the QR branch of `SshSetupScreen`:
 * - The camera is requested as soon as the step opens: the user just chose
 *   to scan. Chrome asks for permission once per extension.
 * - Each decoded code gets the same check as a pasted key
 *   (`validateImportedVaultKey`). An invalid code shows why, and the camera
 *   keeps looking, so the user can simply show the right code. Results are
 *   handled at most once a second so a wrong code does not flood the page.
 * - A valid code stops the camera and moves on to the passphrase step.
 *
 * Frames are decoded in memory and dropped. The camera is released whenever
 * the step goes away (accepted, Back, or the page closing).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import { decodeQrFrame, decodeSize } from '../../onboarding/qr-decode.js';
import { describeFailure } from '../shared/client.js';

/** Time between decode attempts. jsQR takes tens of ms per frame; this keeps the tab responsive. */
const SCAN_INTERVAL_MS = 200;
/** Android's `ResultThrottleMillis`. */
const RESULT_THROTTLE_MS = 1_000;

type CameraState = 'starting' | 'scanning' | 'denied' | 'unavailable';

/** The browser refused camera access (the user, or a policy). */
function isPermissionError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
}

export function QrScanStep({ onAccepted, onCancel }: { onAccepted: (container: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<CameraState>('starting');
  const [error, setError] = useState<string | null>(null);
  // Bumped by "Try again" to restart the camera effect.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let lastHandled = 0;
    const canvas = document.createElement('canvas');
    // Hints Chrome to keep the canvas in CPU memory, since every frame is read back.
    const context = canvas.getContext('2d', { willReadFrequently: true });

    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };

    const scan = () => {
      if (stopped) return;
      const element = video.current;
      if (element && context && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && element.videoWidth > 0) {
        const size = decodeSize(element.videoWidth, element.videoHeight);
        canvas.width = size.width;
        canvas.height = size.height;
        context.drawImage(element, 0, 0, size.width, size.height);
        const text = decodeQrFrame(context.getImageData(0, 0, size.width, size.height).data, size.width, size.height);
        const now = Date.now();
        if (text !== null && now - lastHandled >= RESULT_THROTTLE_MS) {
          lastHandled = now;
          const result = validateImportedVaultKey(text);
          if (result.ok) {
            stop();
            onAccepted(result.container);
            return;
          }
          setError(describeFailure(result.error));
        }
      }
      timer = setTimeout(scan, SCAN_INTERVAL_MS);
    };

    setCamera('starting');
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then(async (media) => {
        stream = media;
        if (stopped || !video.current) {
          stop();
          return;
        }
        video.current.srcObject = media;
        await video.current.play();
        setCamera('scanning');
        scan();
      })
      .catch((cause: unknown) => {
        if (!stopped) setCamera(isPermissionError(cause) ? 'denied' : 'unavailable');
      });

    return stop;
  }, [attempt]);

  return (
    <div class="panel">
      <header>
        <h2>Login with QR Code</h2>
        <p class="muted">
          Step 1 of 2. On your phone, open your VaultKey in the Vault app, choose Show VaultKey as QR Code, then hold it up to
          this computer’s camera.
        </p>
      </header>
      {camera === 'denied' && (
        <p class="error" role="alert">
          Camera access is off, so the QR code cannot be scanned. Allow the camera for this extension in Chrome’s site
          settings and try again, or go back and paste your VaultKey instead.
        </p>
      )}
      {camera === 'unavailable' && (
        <p class="error" role="alert">
          The camera could not be opened. Close other apps that may be using it and try again, or go back and paste your
          VaultKey instead.
        </p>
      )}
      {(camera === 'starting' || camera === 'scanning') && (
        // Mirrored like a selfie view so moving the phone feels natural; frames
        // are decoded unmirrored, straight from the video element.
        <div class="qr-frame">
          <video ref={video} class="qr-preview" muted playsInline aria-label="Camera preview" />
        </div>
      )}
      {camera === 'starting' && <p class="muted">Starting the camera…</p>}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="actions">
        {(camera === 'denied' || camera === 'unavailable') && (
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        )}
        <button type="button" class="secondary" onClick={onCancel}>
          Back
        </button>
      </div>
    </div>
  );
}
