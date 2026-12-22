// src/components/onboarding/toasterActions.tsx
//
// The action row of the launcher toasters, in one place: the browser-extension
// card, the demo-video card, the support card and the server notice card all
// draw it from here. Moved unchanged from those three cards on 2026-12-21; each
// still draws exactly what it drew before.
//
//   row        marginTop auto pins it to the bottom of the column, 22px between
//              the two buttons, wrapping if a label runs long
//   ToasterCta the outlined primary with its arrow
//   ToasterTextButton the quiet decline ("Not now", "Maybe later")
//
// Same on macOS and Windows: no platform input. No focus ring anywhere:
// keyboard focus shows each button's hover look instead.

import React, { useEffect, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';

export const TOASTER_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';

// The extension card's measured ink (see BrowserExtensionToaster), the roles
// the buttons use: strong for the label on hover, body for the decline on
// hover, faint for the decline at rest (a control, so it clears 4.5:1).
const INK_DARK = {
  strong: '#F2F2F4',
  body:   'rgba(255,255,255,0.66)',
  faint:  'rgba(255,255,255,0.48)',
};
const INK_LIGHT = {
  strong: '#0B1020',
  body:   'rgba(11,16,32,0.68)',
  faint:  'rgba(11,16,32,0.58)',
};

// One curve for every eased property on the cards.
const EASE_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';

// CTA. Inside the band where a hover still feels attached to the pointer.
// The exit is quicker than the entrance: the user deciding may take its
// time, the system letting go should not.
// A focus moved by a script (a card focusing its button when it opens) must not
// show the CTA's hover look. focus({ focusVisible: false }) asks the engine for
// that, but an engine may ignore the option and still match :focus-visible, so
// the button is also marked for that one focus; its blur clears the mark, and a
// keyboard focus after that shows the look as usual (2026-12-22).
export const SCRIPTED_FOCUS_ATTR = 'data-scripted-focus';

type FocusTarget = Pick<HTMLElement, 'setAttribute' | 'removeAttribute' | 'hasAttribute' | 'matches' | 'focus'>;

/** Focus `el` from a script, without its focus look. */
export function focusFromScript(el: FocusTarget): void {
  el.setAttribute(SCRIPTED_FOCUS_ATTR, '');
  el.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
}

/** Whether this focus shows the hover look: a keyboard focus, never a scripted one. */
export function focusShowsLook(el: FocusTarget): boolean {
  return !el.hasAttribute(SCRIPTED_FOCUS_ATTR) && el.matches(':focus-visible');
}

/** On blur: the scripted mark lasts one focus. */
export function clearScriptedFocus(el: FocusTarget): void {
  el.removeAttribute(SCRIPTED_FOCUS_ATTR);
}

export const CTA_IN  = 420;
export const CTA_OUT = 280;

/** The row that holds the two buttons, pinned to the bottom of the card's column. */
export const TOASTER_ACTION_ROW: Readonly<React.CSSProperties> = Object.freeze({
  marginTop: 'auto', paddingTop: '34px',
  display: 'flex', alignItems: 'center', gap: '22px', flexWrap: 'wrap',
});

/*
  Outlined, not filled. On a flat card a filled button is the strongest
  object on the page and pulls the eye off the image; a hairline outline says
  "button" at a fraction of the weight. Hover is three quiet channels on one
  curve: the outline and label brighten, a faint fill arrives, and the arrow
  travels 3px. Press compresses the whole thing.

  `busy` is for a card whose action takes a moment (opening the store, the
  browser): the button is disabled and dimmed while it runs. A card that never
  waits leaves it out, and then nothing about busy is drawn at all.
  `open` is the card's visibility: hover and press are dropped when it closes,
  so the next opening starts at rest.
*/
export function ToasterCta({
  isLight, label, onClick, busy, open = true, buttonProps,
}: {
  isLight: boolean;
  label: string;
  onClick: () => void;
  busy?: boolean;
  open?: boolean;
  /** Extra attributes for the <button> (data-* hooks); never its style. */
  buttonProps?: Record<`data-${string}`, string | undefined>;
}) {
  const [ctaActive, setCtaActive]   = useState(false);
  const [ctaPressed, setCtaPressed] = useState(false);
  const reduced = useReducedMotion() ?? false;
  useEffect(() => {
    if (!open) { setCtaActive(false); setCtaPressed(false); }
  }, [open]);
  const INK = isLight ? INK_LIGHT : INK_DARK;
  const ctaDur = ctaActive ? CTA_IN : CTA_OUT;
  const waits = busy !== undefined;

  return (
    <button
      {...buttonProps}
      type="button"
      onClick={onClick}
      disabled={waits ? busy : undefined}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setCtaActive(true); }}
      onPointerLeave={() => { setCtaActive(false); setCtaPressed(false); }}
      onPointerDown={() => setCtaPressed(true)}
      onPointerUp={() => setCtaPressed(false)}
      onFocus={e => { if (focusShowsLook(e.currentTarget)) setCtaActive(true); }}
      onBlur={e => { clearScriptedFocus(e.currentTarget); setCtaActive(false); }}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '8px',
        padding: '9px 14px',
        borderRadius: '9px',
        border: `1px solid ${isLight
          ? (ctaActive ? 'rgba(11,16,32,0.46)' : 'rgba(11,16,32,0.22)')
          : (ctaActive ? 'rgba(255,255,255,0.44)' : 'rgba(255,255,255,0.24)')}`,
        background: isLight
          ? (ctaActive ? 'rgba(11,16,32,0.04)' : 'rgba(11,16,32,0)')
          : (ctaActive ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0)'),
        outline: 'none',
        cursor: busy ? 'progress' : 'pointer',
        fontFamily: TOASTER_FONT,
        fontSize: '13px', fontWeight: 500, letterSpacing: '-0.01em',
        color: ctaActive ? INK.strong : (isLight ? 'rgba(11,16,32,0.84)' : 'rgba(255,255,255,0.88)'),
        ...(waits ? { opacity: busy ? 0.55 : 1 } : null),
        transform: ctaPressed && !reduced ? 'scale(0.97)' : 'none',
        transition:
          `border-color ${ctaDur}ms ${EASE_CSS}, background-color ${ctaDur}ms ${EASE_CSS},`
          + ` color ${ctaDur}ms ${EASE_CSS},${waits ? ` opacity 200ms ${EASE_CSS},` : ''} transform 120ms ${EASE_CSS}`,
      }}
    >
      <span>{label}</span>
      <ArrowRight
        size={14} strokeWidth={1.9} aria-hidden
        style={{
          flex: 'none',
          transform: ctaActive && !reduced ? 'translateX(3px)' : 'translateX(0)',
          transition: `transform ${ctaDur}ms ${EASE_CSS}`,
        }}
      />
    </button>
  );
}

/** The quiet decline: faint text that comes up to body ink on hover or focus. */
export function ToasterTextButton({ isLight, label, onClick }: {
  isLight: boolean;
  label: string;
  onClick: () => void;
}) {
  const INK = isLight ? INK_LIGHT : INK_DARK;
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        background: 'none', border: 0, padding: '9px 0',
        cursor: 'pointer', fontFamily: TOASTER_FONT,
        fontSize: '13px', fontWeight: 500, letterSpacing: '-0.008em',
        color: INK.faint,
        transition: `color 200ms ${EASE_CSS}`,
      }}
      onMouseEnter={e => (e.currentTarget.style.color = INK.body)}
      onMouseLeave={e => (e.currentTarget.style.color = INK.faint)}
      onFocus={e => (e.currentTarget.style.color = INK.body)}
      onBlur={e => (e.currentTarget.style.color = INK.faint)}
    >
      {label}
    </button>
  );
}
