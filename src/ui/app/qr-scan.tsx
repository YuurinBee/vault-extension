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
 * In the side panel Chrome may refuse the camera without asking (it cannot
 * always show its permission prompt there), so when the camera is refused in
 * the panel the step also offers to continue in a tab.
 *
 * Frames are decoded in memory and dropped. The camera is released whenever
 * the step goes away (accepted, Back, or the page closing).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { validateImportedVaultKey } from '../../onboarding/imported-key.js';
import { decodeQrFrame, decodeSize } from '../../onboarding/qr-decode.js';
import { describeFailure } from '../shared/client.js';
import { isSidePanel, openAppTab } from '../shared/surface.js';
import { Illustration, Nav, TabIcon, Warning } from '../shared/ui.js';

/** Time between decode attempts. jsQR takes tens of ms per frame; this keeps the tab responsive. */
const SCAN_INTERVAL_MS = 200;
/** Android's `ResultThrottleMillis`. */
const RESULT_THROTTLE_MS = 1_000;

type CameraState = 'starting' | 'scanning' | 'denied' | 'missing' | 'unavailable';

/** The browser refused camera access (the user, or a policy). */
function isPermissionError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
}

/** The computer has no camera at all, so "close other apps" would not help. */
function isNoCameraError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'OverconstrainedError');
}

/** What each camera failure tells the user, and what they can do next. */
const CAMERA_FAILURE = {
  denied:
    'Camera access is off, so the QR code cannot be scanned. Allow the camera for this extension in Chrome’s site settings and try again, or paste your VaultKey instead.',
  missing: 'No camera was found on this computer. Connect a webcam and try again, or paste your VaultKey instead.',
  unavailable: 'The camera could not be opened. Close other apps that may be using it and try again, or paste your VaultKey instead.',
} as const;

export function QrScanStep({
  onAccepted,
  onCancel,
  onPasteInstead,
}: {
  onAccepted: (container: string) => void;
  onCancel: () => void;
  /** Leaves the scanner for Login with VaultKey (paste), for computers whose camera cannot be used. */
  onPasteInstead: () => void;
}) {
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
        if (!stopped) setCamera(isPermissionError(cause) ? 'denied' : isNoCameraError(cause) ? 'missing' : 'unavailable');
      });

    return stop;
  }, [attempt]);

  const failed = camera === 'denied' || camera === 'missing' || camera === 'unavailable';
  return (
    <div class="screen">
      <Nav onBack={onCancel} />
      {failed ? (
        <div class="camera off" role="img" aria-label="Camera unavailable">
          <Illustration name="camera-off" />
        </div>
      ) : (
        // Mirrored like a selfie view so moving the phone feels natural; frames
        // are decoded unmirrored, straight from the video element.
        <div class="camera">
          <video ref={video} class="qr-preview" muted playsInline aria-label="Camera preview" />
        </div>
      )}
      <div class="hero">
        <h1 class="hero-title">Login with QR Code</h1>
        <p class="lead">
          On your phone, open your VaultKey in the Vault app, choose Show VaultKey as QR Code, then hold it up to this computer’s
          camera.
        </p>
      </div>
      <div class="body">
        {camera === 'starting' && <p class="status-line">Starting the camera…</p>}
        {failed && <Warning>{CAMERA_FAILURE[camera]}</Warning>}
        {error && <Warning>{error}</Warning>}
      </div>
      {failed && (
        <div class="bottom">
          <button type="button" class="btn dark" onClick={onPasteInstead}>
            Paste VaultKey Instead
          </button>
          <button type="button" class="btn" onClick={() => setAttempt((n) => n + 1)}>
            Try Again
          </button>
          {camera === 'denied' && isSidePanel() && (
            <button
              type="button"
              class="surface-btn"
              onClick={async () => {
                await openAppTab();
                window.close();
              }}
            >
              <TabIcon />
              Scan in a Tab Instead
            </button>
          )}
        </div>
      )}
    </div>
  );
}
