/**
 * Shared building blocks for the redesigned screens, taken from the
 * "Vault - [UX" Figma file (frames are 360 x 802; sizes here are the Figma
 * values at 1x). Every screen is one phone-width column: a top row with a
 * blue "Back" link and a centred title, the content, and the main action
 * pinned near the bottom. docs/design.md describes the system.
 *
 * Icons and illustrations are inline SVG so they need no network request and
 * stay sharp at any zoom. They are decorative (`aria-hidden`); every control
 * that uses one also has a text label or an `aria-label`.
 */
import type { ComponentChildren, Ref } from 'preact';
import { useState } from 'preact/hooks';

type IconProps = { size?: number };

export function ChevronLeftIcon() {
  return (
    <svg aria-hidden="true" width="11" height="18" viewBox="0 0 11 18" fill="none">
      <path d="M9.5 1.5L2 9l7.5 7.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

export function ChevronRightIcon() {
  return (
    <svg aria-hidden="true" width="8" height="14" viewBox="0 0 8 14" fill="none">
      <path d="M1.5 1.5L6.5 7l-5 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/** The account circle shown before a key's name, as on the Figma key card. */
export function PersonIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 15 15" fill="none">
      <circle cx="7.5" cy="7.5" r="6.6" stroke="currentColor" stroke-width="1.2" />
      <circle cx="7.5" cy="6" r="2.4" stroke="currentColor" stroke-width="1.2" />
      <path d="M3.3 12.3c1-1.6 2.5-2.4 4.2-2.4s3.2.8 4.2 2.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    </svg>
  );
}

export function CopyIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 15 15" fill="none">
      <rect x="5.2" y="5.2" width="8.6" height="8.6" rx="1.6" stroke="currentColor" stroke-width="1.3" />
      <path d="M10 3V2.8A1.6 1.6 0 0 0 8.4 1.2H2.8A1.6 1.6 0 0 0 1.2 2.8v5.6A1.6 1.6 0 0 0 2.8 10H3" stroke="currentColor" stroke-width="1.3" />
    </svg>
  );
}

export function EyeIcon({ crossed }: { crossed: boolean }) {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22" fill="none">
      <path d="M1.5 11s3.8-7 9.5-7 9.5 7 9.5 7-3.8 7-9.5 7-9.5-7-9.5-7z" stroke="currentColor" stroke-width="1.6" />
      <circle cx="11" cy="11" r="3" stroke="currentColor" stroke-width="1.6" />
      {crossed && <path d="M3 3l16 16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />}
    </svg>
  );
}

export function GearIcon() {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.6" />
      <path
        d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
        stroke="currentColor"
        stroke-width="1.6"
      />
    </svg>
  );
}

export function LockIcon() {
  return (
    <svg aria-hidden="true" width="14" height="16" viewBox="0 0 14 16" fill="none">
      <path d="M3.5 7V5a3.5 3.5 0 0 1 7 0v2" stroke="currentColor" stroke-width="1.6" />
      <rect x="1.5" y="7" width="11" height="7.5" rx="1.6" stroke="currentColor" stroke-width="1.6" />
    </svg>
  );
}

/** A window with a strip on its right: the side panel. */
export function SidePanelIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" stroke-width="1.4" />
      <path d="M10 2.5v11" stroke="currentColor" stroke-width="1.4" />
    </svg>
  );
}

/** A window with a tab along its top: a full browser tab. */
export function TabIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" stroke-width="1.4" />
      <path d="M1.5 6h13M6 2.5V6" stroke="currentColor" stroke-width="1.4" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
      <path d="M9 2v14M2 9h14" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
    </svg>
  );
}

export function CheckCircleIcon({ size = 12 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12" fill="none">
      <circle cx="6" cy="6" r="5.3" stroke="currentColor" stroke-width="1.1" />
      <path d="M3.6 6.2l1.6 1.6 3.2-3.4" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

export function SyncIcon({ size = 12 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12" fill="none">
      <path
        d="M10.3 5.2A4.4 4.4 0 0 0 2.4 3.6M1.7 1.6v2.3H4M1.7 6.8a4.4 4.4 0 0 0 7.9 1.6M10.3 10.4V8.1H8"
        stroke="currentColor"
        stroke-width="1.1"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** A circle with a cross: a failed check or backup. */
export function FailIcon({ size = 12 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12" fill="none">
      <circle cx="6" cy="6" r="5.3" stroke="currentColor" stroke-width="1.1" />
      <path d="M4.2 4.2l3.6 3.6M7.8 4.2L4.2 7.8" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
    </svg>
  );
}

/** An empty circle: not checked yet, or missing. */
export function IdleIcon({ size = 12 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12" fill="none">
      <circle cx="6" cy="6" r="5.3" stroke="currentColor" stroke-width="1.1" stroke-dasharray="2 2" />
    </svg>
  );
}

function WarnIcon() {
  return (
    <svg aria-hidden="true" width="15" height="14" viewBox="0 0 15 14" fill="none">
      <path d="M7.5 1.4L14 12.6H1L7.5 1.4z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
      <path d="M7.5 5.3v3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
      <circle cx="7.5" cy="10.6" r=".75" fill="currentColor" />
    </svg>
  );
}

// Line illustrations redrawn from the Figma file at 160 x 126: light grey
// strokes with dark grey fills, the same style as its onboarding screens.
const STROKE = {
  stroke: 'currentColor',
  'stroke-width': 4,
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
} as const;
const ART = {
  clipboard: (
    <>
      <rect x="33" y="13" width="93" height="105" rx="8" {...STROKE} />
      <rect x="57" y="5" width="45" height="24" rx="10" fill="#3A3A3A" {...STROKE} />
      <path d="M63 73l13 14 26-34" {...STROKE} />
    </>
  ),
  lockarrow: (
    <>
      <path d="M134 74A56 56 0 1 1 133 39" {...STROKE} />
      <path d="M133 18v21h-21" {...STROKE} />
      <path d="M67 58v-8a13 13 0 0 1 26 0v8" {...STROKE} />
      <rect x="60" y="58" width="41" height="27" rx="4" fill="#3A3A3A" {...STROKE} />
    </>
  ),
  padlock: (
    <>
      <path d="M50 51V36a30 30 0 0 1 60 0v15" {...STROKE} />
      <rect x="38" y="51" width="84" height="66" rx="8" fill="#3A3A3A" {...STROKE} />
      <circle cx="80" cy="84" r="4" {...STROKE} />
    </>
  ),
  'camera-off': (
    <>
      <path d="M42 34h12l5-8h42l5 8h12a8 8 0 0 1 8 8v40a8 8 0 0 1-8 8H42a8 8 0 0 1-8-8V42a8 8 0 0 1 8-8z" {...STROKE} />
      <circle cx="80" cy="60" r="15" fill="#3A3A3A" {...STROKE} />
      <path d="M34 14l92 84" stroke="#232323" stroke-width="10" stroke-linecap="round" />
      <path d="M34 14l92 84" {...STROKE} />
    </>
  ),
};
export type ArtName = keyof typeof ART;

export function Illustration({ name }: { name: ArtName }) {
  return (
    <svg class="art" aria-hidden="true" width="160" height="126" viewBox="0 0 160 126" fill="none">
      {ART[name]}
    </svg>
  );
}

/**
 * The top row of a screen: an optional blue "Back" link on the left, the
 * screen title (the page's `h1`) in the middle, and an optional control on the
 * right. `start` replaces the Back link when a screen needs another control there.
 */
export function Nav({
  title,
  onBack,
  backDisabled,
  start,
  end,
  titleRef,
}: {
  title?: string;
  onBack?: () => void;
  backDisabled?: boolean;
  start?: ComponentChildren;
  end?: ComponentChildren;
  titleRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <header class="nav">
      <div class="nav-start">
        {onBack ? (
          <button type="button" class="link" disabled={backDisabled} onClick={onBack}>
            <ChevronLeftIcon />
            Back
          </button>
        ) : (
          start
        )}
      </div>
      {title ? (
        <h1 class="nav-title" ref={titleRef} tabIndex={-1}>
          {title}
        </h1>
      ) : (
        <span />
      )}
      <div class="nav-end">{end}</div>
    </header>
  );
}

/** The illustration, title and short text that open each onboarding-style screen. */
export function Hero({ art, title, children }: { art: ArtName; title: string; children?: ComponentChildren }) {
  return (
    <div class="hero">
      <Illustration name={art} />
      <h1 class="hero-title">{title}</h1>
      {children && <p class="lead">{children}</p>}
    </div>
  );
}

/** A red warning line with a triangle, as the Figma file shows errors. */
export function Warning({ children, alert = true }: { children: ComponentChildren; alert?: boolean }) {
  return (
    <p class="warn" role={alert ? 'alert' : undefined}>
      <WarnIcon />
      <span>{children}</span>
    </p>
  );
}

/**
 * A passphrase field with the label above it and the Figma eye button that
 * shows or hides what was typed. Showing it only changes the input type; the
 * value never leaves the field.
 */
export function PasswordField({
  id,
  label,
  value,
  onInput,
  disabled,
  autofocus,
  invalid,
}: {
  id: string;
  label: string;
  value: string;
  onInput: (value: string) => void;
  disabled?: boolean;
  autofocus?: boolean;
  invalid?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <div class="input-wrap">
        <input
          id={id}
          // Preact types each input `type` separately; switching one element
          // keeps focus and caret, where swapping two inputs would not.
          type={(visible ? 'text' : 'password') as 'text'}
          class="secret"
          autocomplete="off"
          spellcheck={false}
          autofocus={autofocus}
          value={value}
          disabled={disabled}
          aria-invalid={invalid ? 'true' : undefined}
          onInput={(event) => onInput((event.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="reveal"
          aria-pressed={visible}
          aria-label={visible ? 'Hide what is typed' : 'Show what is typed'}
          onClick={() => setVisible(!visible)}
        >
          <EyeIcon crossed={visible} />
        </button>
      </div>
    </div>
  );
}

export function Copyright() {
  return <p class="copyright">©Copyright ZenTen 2025-2026</p>;
}
