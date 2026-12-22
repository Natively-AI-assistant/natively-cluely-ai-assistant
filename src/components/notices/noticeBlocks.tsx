// src/components/notices/noticeBlocks.tsx
//
// One renderer per block type a server notice may hold (schema 1,
// src/lib/notices/noticeSchema.mjs; a test keeps the two lists equal). The
// blocks arrive validated, and they are drawn as React text nodes and inline
// style values only: no HTML, no class names, no CSS strings from the server.
// Colours are the validated palette's (#hex or rgba(), checked by the schema).
// Pictures are the data: URLs main handed over, never a remote address.
//
// Type follows the other launcher toasters (BrowserExtensionToaster,
// SupportToaster): by default a plain 12px eyebrow and a large light heading;
// `caps` gives the eyebrow spaced capitals, `weight: 'bold'` the heading the
// permissions card's bold title. Every text block takes an optional size, and
// 'md' (the default) is each piece's look before sizes existed (heading: 'lg').

import React, { useEffect, useState } from 'react';
import { motion, type Variants } from 'framer-motion';
import type { NoticeBlock, NoticeButton, NoticeTextSize, Palette } from '../../lib/notices/noticeSchema.mjs';
import { countdownMsLeft, formatCountdown, withAlpha } from '../../lib/notices/noticeView.mjs';
import { ToasterCta, ToasterTextButton, TOASTER_ACTION_ROW } from '../onboarding/toasterActions';

export const NOTICE_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';

// Light: 34px is the support and demo cards' heading, 44px the extension card's.
// Bold: the permissions-card scale the notice card had before weights.
const HEADING = {
  light: { md: { px: 24, track: '-0.025em', lead: 1.15 }, lg: { px: 34, track: '-0.032em', lead: 1.08 }, xl: { px: 44, track: '-0.035em', lead: 1.02 } },
  bold:  { md: { px: 19, track: '-0.03em', lead: 1.2 },   lg: { px: 24, track: '-0.03em', lead: 1.2 },   xl: { px: 30, track: '-0.03em', lead: 1.12 } },
} as const;
// Plain is the toasters' 12px line; caps the 11px spaced capitals.
const EYEBROW_PX = { plain: { sm: 11, md: 12, lg: 13 }, caps: { sm: 10, md: 11, lg: 12 } } as const;
const TEXT_PX = { sm: 12.5, md: 13.5, lg: 15 } as const;
const LIST_PX = { sm: 12, md: 13, lg: 14.5 } as const;
const PRICE_PX = {
  sm: { amount: 24, was: 13, period: 12 },
  md: { amount: 30, was: 14, period: 13 },
  lg: { amount: 38, was: 16, period: 14 },
} as const;
const COUNTDOWN_PX = { sm: 13, md: 15, lg: 18 } as const;
// Body copy stops at a readable measure on the full-width card (the toasters
// stop theirs at 300px in a 58% column).
const TEXT_MEASURE = '440px';

/** A small label: plain (the toasters' eyebrow) or spaced capitals. */
function labelStyle(size: NoticeTextSize, caps: boolean | undefined, color: string): React.CSSProperties {
  return caps ? {
    fontSize: `${EYEBROW_PX.caps[size]}px`, fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase',
    color, lineHeight: 1.3,
  } : {
    fontSize: `${EYEBROW_PX.plain[size]}px`, fontWeight: 500, letterSpacing: '-0.005em',
    color, lineHeight: 1.3,
  };
}
const SPACER_SIZE = { sm: 4, md: 12, lg: 24 } as const;
const IMAGE_HEIGHT = { sm: 72, md: 112, lg: 160 } as const;

export interface BlockContext {
  palette: Palette;
  align: 'left' | 'center';
  /** image id → data: URL, every one checked by prepareNotice. */
  images: Record<string, string>;
  reduced: boolean;
  /** The resolved theme: the buttons take the toasters' look for it. */
  isLight: boolean;
  /** Small labels' ink (eyebrow, countdown label): the toasters' quiet role, a step under muted. */
  quiet: string;
  onButton: (button: NoticeButton) => void;
  /** The id the dialog is labelled by, on the first heading. */
  headingId?: string;
}

export const NoticeBlockView: React.FC<{ block: NoticeBlock; ctx: BlockContext }> = ({ block, ctx }) => {
  const { palette } = ctx;
  switch (block.type) {
    case 'eyebrow':
      return (
        <div style={{ ...labelStyle(block.size ?? 'md', block.caps, ctx.quiet), overflowWrap: 'anywhere' }}>
          {block.text}
        </div>
      );

    case 'heading': {
      const weight = block.weight ?? 'light';
      const t = HEADING[weight][block.size ?? 'lg'];
      return (
        <h2 id={ctx.headingId} style={{
          fontSize: `${t.px}px`, fontWeight: weight === 'light' ? 300 : 700, letterSpacing: t.track,
          lineHeight: t.lead, color: palette.text, margin: 0,
          // balanced lines: a wrapped heading never leaves one word alone
          overflowWrap: 'anywhere', textWrap: 'balance',
        } as React.CSSProperties}>
          {block.text}
        </h2>
      );
    }

    case 'text':
      return (
        <p style={{
          fontSize: `${TEXT_PX[block.size ?? 'md']}px`, lineHeight: 1.55, letterSpacing: '-0.008em', color: palette.muted, margin: 0,
          maxWidth: TEXT_MEASURE, whiteSpace: 'pre-line', overflowWrap: 'anywhere', textWrap: 'pretty',
        } as React.CSSProperties}>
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
            <li key={i} style={{ display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: `${LIST_PX[block.size ?? 'md']}px`, lineHeight: 1.5, color: palette.text }}>
              <span aria-hidden style={{
                flex: 'none', width: '5px', height: '5px', borderRadius: '50%',
                background: palette.accent, transform: 'translateY(-2px)',
              }} />
              <span style={{ overflowWrap: 'anywhere' }}>{item}</span>
            </li>
          ))}
        </ul>
      );

    case 'price': {
      const px = PRICE_PX[block.size ?? 'md'];
      return (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: `${px.amount}px`, fontWeight: 600, letterSpacing: '-0.03em', lineHeight: 1.1, color: palette.text }}>
            {block.amount}
          </span>
          {block.was && (
            <span style={{ fontSize: `${px.was}px`, color: palette.muted, textDecoration: 'line-through' }}>
              {block.was}
            </span>
          )}
          {block.period && (
            <span style={{ fontSize: `${px.period}px`, color: palette.muted }}>{block.period}</span>
          )}
        </div>
      );
    }

    case 'countdown':
      return <CountdownBlock to={block.to} label={block.label} size={block.size ?? 'md'} caps={block.caps} quiet={ctx.quiet} palette={palette} />;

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
      return <NoticeActionRow items={block.items} isLight={ctx.isLight} align={ctx.align} onPress={ctx.onButton} />;

    default:
      // validatePayload refuses any other type before the card draws.
      return null;
  }
};

// ─── Countdown ────────────────────────────────────────────────────

const CountdownBlock: React.FC<{
  to: string; label?: string; size: NoticeTextSize; caps?: boolean; quiet: string; palette: Palette;
}> = ({ to, label, size, caps, quiet, palette }) => {
  const px = COUNTDOWN_PX[size];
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
        <span style={labelStyle(size, caps, quiet)}>
          {label}
        </span>
      )}
      <span role="timer" style={{
        fontSize: `${px}px`, fontWeight: 600, letterSpacing: '-0.01em', color: palette.accent,
        fontVariantNumeric: 'tabular-nums',
      }}>
        {formatCountdown(left)}
      </span>
    </div>
  );
};

// ─── Buttons ──────────────────────────────────────────────────────
// The launcher toasters' own action row (onboarding/toasterActions.tsx, shared
// with the extension, demo-video and support cards): the outlined button with
// its arrow, then quiet text buttons ("Not now"), 22px apart, pinned to the
// bottom of the column. The server only picks which button is the primary;
// its palette never colours a button. At most one outlined button: the first
// `primary` is drawn outlined and placed first, every other button (a
// secondary, a plain, a second primary) is a text button, in payload order.

/** Every button of the message, in the order the row draws them. */
export function orderNoticeButtons(items: readonly NoticeButton[]): { cta: NoticeButton | null; rest: NoticeButton[] } {
  const cta = items.find((b) => b.style === 'primary') ?? null;
  return { cta, rest: items.filter((b) => b !== cta) };
}

export const NoticeActionRow: React.FC<{
  items: readonly NoticeButton[];
  isLight: boolean;
  align: 'left' | 'center';
  onPress: (button: NoticeButton) => void;
  /**
   * Pinned to the bottom of a full-height card (marginTop auto, as on the
   * toasters, with 28px kept above it); otherwise it sits the row's fixed
   * 34px under the last block, on a card as tall as its content.
   */
  pinned?: boolean;
  /** The entrance tier the row is (the toasters' item variants). */
  variants?: Variants;
}> = ({ items, isLight, align, onPress, pinned = true, variants }) => {
  const { cta, rest } = orderNoticeButtons(items);
  return (
    <motion.div variants={variants} role="group" style={{
      ...TOASTER_ACTION_ROW, alignSelf: 'stretch', flex: 'none',
      // pinned: at least 28px over the buttons when the words fill the card
      // (marginTop auto gives more whenever there is room); fitted: always 34
      ...(pinned ? { paddingTop: '28px' } : { marginTop: 0 }),
      // a row that wraps (three buttons, a long label) stays one group
      rowGap: '6px',
      justifyContent: align === 'center' ? 'center' : 'flex-start',
    }}>
      {cta && (
        <ToasterCta
          isLight={isLight}
          label={cta.label}
          onClick={() => onPress(cta)}
          // the card moves focus to its primary button when it opens
          buttonProps={{ 'data-notice-primary': '' }}
        />
      )}
      {rest.map((b) => (
        <ToasterTextButton key={b.id} isLight={isLight} label={b.label} onClick={() => onPress(b)} />
      ))}
    </motion.div>
  );
};
