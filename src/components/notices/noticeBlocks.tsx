// src/components/notices/noticeBlocks.tsx
//
// One renderer per block type a server notice may hold (schema 1,
// src/lib/notices/noticeSchema.mjs; a test keeps the two lists equal). The
// blocks arrive validated, and they are drawn as React text nodes and inline
// style values only: no HTML, no class names, no CSS strings from the server.
// Colours are the validated palette's (#hex or rgba(), checked by the schema).
// Pictures are the data: URLs main handed over, never a remote address.
//
// Type sizes follow the permissions card (PermissionsToaster.tsx): 11px
// uppercase eyebrow, a 24px bold title, 13px body at 1.65.

import React, { useEffect, useState } from 'react';
import type { NoticeBlock, NoticeButton, Palette } from '../../lib/notices/noticeSchema.mjs';
import { countdownMsLeft, formatCountdown, inkOn, withAlpha } from '../../lib/notices/noticeView.mjs';

export const NOTICE_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';
const EASE_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';

const HEADING_SIZE = { md: 19, lg: 24, xl: 30 } as const;
const SPACER_SIZE = { sm: 4, md: 12, lg: 24 } as const;
const IMAGE_HEIGHT = { sm: 72, md: 112, lg: 160 } as const;

export interface BlockContext {
  palette: Palette;
  align: 'left' | 'center';
  /** image id → data: URL, every one checked by prepareNotice. */
  images: Record<string, string>;
  reduced: boolean;
  onButton: (button: NoticeButton) => void;
  /** The id the dialog is labelled by, on the first heading. */
  headingId?: string;
}

export const NoticeBlockView: React.FC<{ block: NoticeBlock; ctx: BlockContext }> = ({ block, ctx }) => {
  const { palette } = ctx;
  switch (block.type) {
    case 'eyebrow':
      return (
        <div style={{
          fontSize: '11px', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase',
          color: palette.muted, lineHeight: 1.3,
        }}>
          {block.text}
        </div>
      );

    case 'heading': {
      const px = HEADING_SIZE[block.size ?? 'lg'];
      return (
        <h2 id={ctx.headingId} style={{
          fontSize: `${px}px`, fontWeight: 700, letterSpacing: '-0.03em',
          lineHeight: px >= 30 ? 1.12 : 1.2, color: palette.text, margin: 0,
          overflowWrap: 'anywhere',
        }}>
          {block.text}
        </h2>
      );
    }

    case 'text':
      return (
        <p style={{
          fontSize: '13px', lineHeight: 1.65, color: palette.muted, margin: 0,
          whiteSpace: 'pre-line', overflowWrap: 'anywhere',
        }}>
          {block.text}
        </p>
      );

    case 'list':
      return (
        <ul style={{
          listStyle: 'none', margin: 0, padding: 0,
          display: 'flex', flexDirection: 'column', gap: '7px',
          alignSelf: ctx.align === 'center' ? 'center' : 'stretch', textAlign: 'left',
        }}>
          {block.items.map((item, i) => (
            <li key={i} style={{ display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: '13px', lineHeight: 1.5, color: palette.text }}>
              <span aria-hidden style={{
                flex: 'none', width: '5px', height: '5px', borderRadius: '50%',
                background: palette.accent, transform: 'translateY(-2px)',
              }} />
              <span style={{ overflowWrap: 'anywhere' }}>{item}</span>
            </li>
          ))}
        </ul>
      );

    case 'price':
      return (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '30px', fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1.1, color: palette.text }}>
            {block.amount}
          </span>
          {block.was && (
            <span style={{ fontSize: '14px', color: palette.muted, textDecoration: 'line-through' }}>
              {block.was}
            </span>
          )}
          {block.period && (
            <span style={{ fontSize: '13px', color: palette.muted }}>{block.period}</span>
          )}
        </div>
      );

    case 'countdown':
      return <CountdownBlock to={block.to} label={block.label} palette={palette} />;

    case 'divider':
      return <div aria-hidden style={{ alignSelf: 'stretch', height: '1px', flex: 'none', background: withAlpha(palette.text, 0.12) }} />;

    case 'spacer':
      return <div aria-hidden style={{ height: `${SPACER_SIZE[block.size]}px`, flex: 'none' }} />;

    case 'image': {
      const dataUrl = ctx.images[block.image_id];
      if (!dataUrl) return null;
      return (
        <img
          src={dataUrl}
          alt={block.alt}
          aria-hidden={block.alt === '' ? true : undefined}
          draggable={false}
          style={{
            display: 'block', alignSelf: 'stretch', flex: 'none',
            width: '100%', height: `${IMAGE_HEIGHT[block.height ?? 'md']}px`,
            objectFit: 'cover', borderRadius: '10px',
          }}
        />
      );
    }

    case 'buttons':
      return (
        <div role="group" style={{
          display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
          justifyContent: ctx.align === 'center' ? 'center' : 'flex-start',
        }}>
          {block.items.map((item) => (
            <NoticeButtonView key={item.id} button={item} palette={palette} reduced={ctx.reduced} onPress={ctx.onButton} />
          ))}
        </div>
      );

    default:
      // validatePayload refuses any other type before the card draws.
      return null;
  }
};

// ─── Countdown ────────────────────────────────────────────────────

const CountdownBlock: React.FC<{ to: string; label?: string; palette: Palette }> = ({ to, label, palette }) => {
  const [left, setLeft] = useState(() => countdownMsLeft(to, Date.now()));
  useEffect(() => {
    const first = countdownMsLeft(to, Date.now());
    setLeft(first);
    if (first <= 0) return;
    const id = window.setInterval(() => {
      const next = countdownMsLeft(to, Date.now());
      setLeft(next);
      if (next <= 0) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [to]);

  return (
    <div style={{ display: 'inline-flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
      {label && (
        <span style={{ fontSize: '11px', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: palette.muted }}>
          {label}
        </span>
      )}
      <span role="timer" style={{
        fontSize: '15px', fontWeight: 600, letterSpacing: '-0.01em', color: palette.accent,
        fontVariantNumeric: 'tabular-nums',
      }}>
        {formatCountdown(left)}
      </span>
    </div>
  );
};

// ─── Buttons ──────────────────────────────────────────────────────
// The three styles of the existing cards: a filled primary in the accent, the
// outlined button of the support and extension cards, and the quiet text
// button ("Maybe later"). Keyboard focus shows the hover state, never a ring.

const NoticeButtonView: React.FC<{
  button: NoticeButton;
  palette: Palette;
  reduced: boolean;
  onPress: (button: NoticeButton) => void;
}> = ({ button, palette, reduced, onPress }) => {
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(false);

  const base: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    height: '36px', borderRadius: '9px', cursor: 'pointer',
    fontFamily: NOTICE_FONT, fontSize: '13px', letterSpacing: '-0.01em', whiteSpace: 'nowrap',
    outline: 'none',
    transform: pressed && !reduced ? 'scale(0.97)' : 'none',
    transition: `background-color 240ms ${EASE_CSS}, border-color 240ms ${EASE_CSS}, color 200ms ${EASE_CSS}, opacity 200ms ${EASE_CSS}, transform 120ms ${EASE_CSS}`,
  };
  const look: React.CSSProperties =
    button.style === 'primary'
      ? {
          padding: '0 16px', fontWeight: 600,
          background: palette.accent, color: inkOn(palette.accent),
          border: '1px solid transparent', opacity: active ? 0.9 : 1,
        }
      : button.style === 'secondary'
      ? {
          padding: '0 14px', fontWeight: 500,
          background: active ? withAlpha(palette.text, 0.05) : 'transparent',
          color: palette.text,
          border: `1px solid ${withAlpha(palette.text, active ? 0.46 : 0.22)}`,
        }
      : {
          padding: '0 4px', fontWeight: 500,
          background: 'none', border: '1px solid transparent',
          color: active ? palette.text : palette.muted,
        };

  return (
    <button
      type="button"
      onClick={() => onPress(button)}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(true); }}
      onPointerLeave={() => { setActive(false); setPressed(false); }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      // the card's own focus move on open (data-notice-scripted-focus) shows no hover look
      onFocus={(e) => { if (!e.currentTarget.dataset.noticeScriptedFocus && e.currentTarget.matches(':focus-visible')) setActive(true); }}
      onBlur={(e) => { delete e.currentTarget.dataset.noticeScriptedFocus; setActive(false); }}
      // the card moves focus to its first primary button when it opens
      data-notice-primary={button.style === 'primary' ? '' : undefined}
      style={{ ...base, ...look }}
    >
      {button.label}
    </button>
  );
};
