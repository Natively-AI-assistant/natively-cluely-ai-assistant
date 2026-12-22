// src/components/notices/ServerNoticeCard.tsx
//
// A message the server signed (2026-12-20), drawn in the frame of the
// permissions card: 600 wide, centred over a dimmed window, pouring out of
// the window's bottom edge like every other popup (GenieModal). A card with a
// picture panel is a fixed 600 x 440 so the picture keeps its shape; any other
// (a colour panel, or none) is as tall as its words, from 260 to 440, with the
// buttons the row's fixed 34px under the last block. Words past 440 are cut
// and fade out above the buttons, which always stay. With a side
// panel it is the permissions card's 60/40 split, the panel inset 8px with
// its own radius, on the right unless the server asks for the left (then the
// split and its padding are mirrored); without one the words take the full
// width. The X stays at the card's top right either way: on the panel when
// the panel is right, on the words' side when it is left or absent.
//
// Presentational. The host (OrchestratedToasterHost) decides when it opens,
// records what happened and carries out the buttons. This file only draws,
// and only what prepareNotice (src/lib/notices/noticeView.mjs) passed: the
// payload is validated again here, and every picture must be a data: URL
// main handed over. A payload that fails is not drawn at all; the host hears
// onRenderFailed and reports render_failed.
//
// Same on macOS and Windows: no platform input at all.

import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { GenieModal } from '../ui/GenieModal';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import type { RendererNotice } from '../../types/electron';
import type { NoticeButton } from '../../lib/notices/noticeSchema.mjs';
import { prepareNotice, gapAfter, inkOn, panelColor, withAlpha } from '../../lib/notices/noticeView.mjs';
import { NoticeBlockView, NoticeActionRow, NOTICE_FONT, type BlockContext } from './noticeBlocks';
import { cardPanelGridStyle } from '../onboarding/cardPanelGrid';
import { NativelyLogoMark } from '../NativelyLogoMark';
import { TOASTER_STAGGER, TOASTER_ITEM, TOASTER_ITEM_REDUCED } from '../onboarding/toasterMotion';
import { focusFromScript } from '../onboarding/toasterActions';

// A picture panel's card, and the tallest any card grows.
const CARD_H = 440;
// The shortest card: a two-line warning with one button still reads as a card.
const CARD_MIN_H = 260;

// The card's drop shadow, shared with the stand-in that carries it mid-genie
// (the support card's).
const SHADOW_LIGHT = '0 30px 70px -28px rgba(16,24,40,0.40)';
const SHADOW_DARK = '0 40px 90px -30px rgba(0,0,0,0.85)';

export interface ServerNoticeCardProps {
  open: boolean;
  notice: RendererNotice;
  /** A button was pressed. The host records it, closes the card and carries the action out. */
  onAction(button: NoticeButton): void;
  /** The close button, Escape or the backdrop. */
  onClose(): void;
  /** The card is drawn (it passed re-validation and is opening). */
  onShown?(): void;
  /** The close has played and the card is gone (GenieModal.onClosed). */
  onClosed?(): void;
  /** Re-validation failed: nothing was drawn. */
  onRenderFailed?(error: string): void;
}

export const ServerNoticeCard: React.FC<ServerNoticeCardProps> = ({
  open, notice, onAction, onClose, onShown, onClosed, onRenderFailed,
}) => {
  const prepared = useMemo(() => prepareNotice(notice), [notice]);
  const isLight = useResolvedTheme() === 'light';
  const reduced = useReducedMotion() ?? false;
  const headingId = useId();
  const visible = open && prepared.ok;

  // Latest callbacks, so the listeners below subscribe once per showing.
  const cb = useRef({ onAction, onClose, onShown, onRenderFailed });
  cb.current = { onAction, onClose, onShown, onRenderFailed };

  // One exit per showing: a double click or Escape during the close is ignored.
  const exitedRef = useRef(false);
  useEffect(() => { if (open) exitedRef.current = false; }, [open, notice.campaignId]);
  const exit = (run: () => void) => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    run();
  };
  const close = () => exit(() => cb.current.onClose());
  const press = (button: NoticeButton) => exit(() => cb.current.onAction(button));

  const failedError = prepared.ok ? null : prepared.error;
  useEffect(() => {
    if (open && failedError !== null) cb.current.onRenderFailed?.(failedError);
  }, [open, failedError, notice.campaignId]);

  useEffect(() => {
    if (visible) cb.current.onShown?.();
  }, [visible, notice.campaignId]);

  // Focus moves into the dialog (it is aria-modal): onto its first primary
  // button, else the card itself. It moves from GenieModal's onOpened, once the
  // card has poured out: while the genie plays the card is visibility:hidden
  // and cannot take focus (as CheckoutHelpPrompt and KeyArrivalPrompt do).
  // When the card closes, focus goes back to where it was, unless the user has
  // since put it elsewhere. No focus ring anywhere, and a button focused by
  // this script does not show its focus look (focusVisible: false); a
  // keyboard focus later still does.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const focusIntoCard = () => {
    const card = cardRef.current;
    if (!card) return;
    const target = card.querySelector<HTMLElement>('button[data-notice-primary]') ?? card;
    try {
      // A button gets focusVisible:false AND the scripted-focus mark
      // (focusFromScript), so it never opens looking hovered, even in an
      // engine that ignores the option; a keyboard focus later still shows it.
      if (target === card) target.focus({ preventScroll: true });
      else focusFromScript(target);
    } catch { /* not focusable now */ }
  };
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const card = cardRef.current;
      const active = document.activeElement;
      const focusStillOurs = !active || active === document.body || (!!card && card.contains(active));
      if (previous && previous.isConnected && focusStillOurs) {
        try { previous.focus({ preventScroll: true }); } catch { /* gone */ }
      }
    };
  }, [visible, notice.campaignId]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // close reads refs only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!prepared.ok) return null;

  const { payload, images } = prepared;
  const { style, side_panel: panel, blocks } = payload.message;
  const palette = style[isLight ? 'light' : 'dark'];
  const align = style.align;
  const alignItems = align === 'center' ? 'center' : 'flex-start';
  // the toasters' quiet role for small labels: muted, a step down in dark
  const quiet = isLight ? palette.muted : withAlpha(palette.muted, 0.79);
  const item = reduced ? TOASTER_ITEM_REDUCED : TOASTER_ITEM;
  const firstHeading = blocks.findIndex((b) => b.type === 'heading');
  const content = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.type !== 'buttons');
  // Every button of the message in one row, as on the other launcher toasters.
  const buttons = blocks.flatMap((b) => (b.type === 'buttons' ? b.items : []));
  const ctx = (i: number): BlockContext => ({
    palette, align, images, reduced, isLight, quiet, onButton: press,
    headingId: i === firstHeading ? headingId : undefined,
  });
  const shadow = isLight ? SHADOW_LIGHT : SHADOW_DARK;
  const view = `notice:${payload.campaign_id}`;

  // The close sits on the panel when there is one, as on the permissions and
  // support cards; the panel's own colour decides its ink. On a picture of
  // unknown brightness it gets a small dark chip so it reads on any image.
  // A colour panel may give a second colour for the dark theme (color_dark).
  const panelFill = panelColor(panel, isLight ? 'light' : 'dark');
  const panelLeft = panel?.position === 'left';
  // Only a picture needs the full height; everything else fits its words.
  const fits = panel?.kind !== 'image';
  // The X sits on the panel only when the panel is on the right.
  const closeOnPanel = !!panel && !panelLeft;
  const closeLook: CloseLook = !closeOnPanel
    ? { ink: palette.muted, chip: false }
    : panelFill !== null
    ? { ink: inkOn(panelFill), chip: false }
    : { ink: '#FFFFFF', chip: true };

  return (
    <GenieModal
      open={visible}
      label="ServerNoticeCard"
      snapshotKey="ServerNoticeCard"
      openingView={view}
      // A new message each time: a kept picture would pour out the last one.
      keepPictures={false}
      zIndex={9998}
      onBackdropClick={close}
      onOpened={focusIntoCard}
      onClosed={onClosed}
      backdropStyle={{ background: isLight ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.6)' }}
      wrapStyle={{ width: '600px', maxWidth: '92vw' }}
      cardStyle={{
        background: palette.background,
        boxShadow: isLight
          ? 'inset 0 0 0 1px rgba(11,16,32,0.10), ' + SHADOW_LIGHT
          : 'inset 0 0 0 1px rgba(255,255,255,0.08), ' + SHADOW_DARK,
        fontFamily: NOTICE_FONT,
        WebkitFontSmoothing: 'antialiased',
        outline: 'none',
      } as React.CSSProperties}
      cardRef={cardRef}
      cardProps={{
        role: 'dialog',
        'aria-modal': true,
        // focusable from code only (the fallback focus target), never by Tab
        tabIndex: -1,
        'aria-labelledby': firstHeading >= 0 ? headingId : undefined,
        'data-genie-view': view,
      }}
      shadow={shadow}
      radius={20}
    >
      <div style={{
        position: 'relative', display: 'flex', alignItems: 'stretch',
        ...(fits ? { minHeight: `${CARD_MIN_H}px`, maxHeight: `${CARD_H}px` } : { height: `${CARD_H}px` }),
      }}>
        {!closeOnPanel && <CloseButton look={closeLook} onClick={close} inset={16} reduced={reduced} />}

        {/* The words. Overflow is cut (and fades), never scrolled, and the
            buttons are their own row outside it, so long text cannot push
            them out of the card. On a card that fits its words, a short
            message is centred between the minimum height's edges.
            Entrance: the toasters' (toasterMotion.ts). The genie pours the
            card out whole, so with motion on the column has none of its own;
            with reduced motion it arrives tier by tier as a plain fade. The
            panel has no entrance of its own either, as on the extension card. */}
        <motion.div
          variants={TOASTER_STAGGER} initial={reduced ? 'hidden' : false} animate="show"
          style={{
          flex: panel ? '1 1 60%' : '1 1 100%', minWidth: 0,
          // 40px on the open edge, 28px against the panel; 48px on the right
          // when the X sits on the words' side, so the first line clears it
          padding: !panel ? '40px 48px 34px 40px' : panelLeft ? '40px 48px 34px 28px' : '40px 28px 34px 40px',
          order: panelLeft ? 2 : 1,
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          justifyContent: fits ? 'center' : undefined,
          textAlign: align, alignItems,
        }}>
          <BlocksArea grow={!fits} alignItems={alignItems}>
            {content.map(({ b, i }, n) => (
              <React.Fragment key={i}>
                {n > 0 && <div aria-hidden style={{ flex: 'none', height: `${gapAfter(content[n - 1].b.type, style.spacing)}px` }} />}
                {/* a tier of the entrance; lays its block out as the column would */}
                <motion.div variants={item} style={{ display: 'flex', flexDirection: 'column', alignSelf: 'stretch', alignItems }}>
                  <NoticeBlockView block={b} ctx={ctx(i)} />
                </motion.div>
              </React.Fragment>
            ))}
          </BlocksArea>
          {buttons.length > 0 && (
            <NoticeActionRow items={buttons} isLight={isLight} align={align} onPress={press} pinned={!fits} variants={item} />
          )}
        </motion.div>

        {panel && (
          <div style={{ flex: '0 0 40%', padding: panelLeft ? '8px 0 8px 8px' : '8px 8px 8px 0', display: 'flex', order: panelLeft ? 1 : 2 }}>
            <div style={{
              position: 'relative', flex: 1,
              borderRadius: '14px', overflow: 'hidden',
              background: panelFill ?? (isLight ? '#EEEFF2' : 'rgba(0,0,0,0.3)'),
              boxShadow: isLight ? 'inset 0 0 0 1px rgba(11,16,32,0.07)' : 'none',
            }}>
              {panel.kind === 'image' && <PanelImage dataUrl={images[panel.image_id]} />}
              {panel.kind === 'color' && panelFill !== null && <ColorPanelFace fill={panelFill} />}
              {closeOnPanel && <CloseButton look={closeLook} onClick={close} inset={8} reduced={reduced} />}
            </div>
          </div>
        )}
      </div>
    </GenieModal>
  );
};

// A colour panel without a picture is never an empty slab: it carries the
// permissions card's guide-panel grid (cardPanelGrid.ts) and the
// Natively mark in the middle. Both take the panel's own ink, so any colour the
// server picks keeps them readable but quiet.
const ColorPanelFace: React.FC<{ fill: string }> = ({ fill }) => {
  const ink = inkOn(fill);
  const lightSurface = ink !== '#FFFFFF';
  return (
    <>
      <div aria-hidden style={cardPanelGridStyle(lightSurface)} />
      <div aria-hidden style={{
        position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: ink, opacity: lightSurface ? 0.34 : 0.5, pointerEvents: 'none',
      }}>
        <NativelyLogoMark size={52} />
      </div>
    </>
  );
};

// The blocks. When they run past the room the card has, the cut is not a hard
// edge through a line: the last 28px fade out above the buttons.
const CUT_FADE = 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)';
const BlocksArea: React.FC<{ grow: boolean; alignItems: string; children: React.ReactNode }> = ({ grow, alignItems, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [cut, setCut] = useState(false);
  // Checked after every render, and again whenever the area or any block
  // changes size (a font arriving, a line rewrapping): the blocks can grow
  // while the area itself keeps its height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setCut(el.scrollHeight > el.clientHeight + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  });
  return (
    <div
      ref={ref}
      data-notice-cut={cut ? '' : undefined}
      style={{
        // full height: the blocks take the room above the pinned buttons;
        // fitted: as tall as they are, shrinking (and cut) only past the maximum
        flex: grow ? '1 1 auto' : '0 1 auto', minHeight: 0, alignSelf: 'stretch', overflow: 'hidden',
        display: 'flex', flexDirection: 'column', alignItems,
        ...(cut ? { maskImage: CUT_FADE, WebkitMaskImage: CUT_FADE } : null),
      }}
    >
      {children}
    </div>
  );
};

const PanelImage: React.FC<{ dataUrl: string }> = ({ dataUrl }) => (
  <img
    src={dataUrl}
    alt=""
    aria-hidden
    draggable={false}
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }}
  />
);

interface CloseLook { ink: string; chip: boolean }

// The toasters' close: 30px hit area, ink up on hover, a small press.
const CloseButton: React.FC<{ look: CloseLook; onClick: () => void; inset: number; reduced: boolean }> = ({ look, onClick, inset, reduced }) => {
  const rest = look.chip ? 0.9 : 0.55;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Close"
      style={{
        position: 'absolute', top: `${inset}px`, right: `${inset}px`, zIndex: 2,
        width: look.chip ? '26px' : '30px', height: look.chip ? '26px' : '30px',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 0, cursor: 'pointer', outline: 'none',
        background: look.chip ? 'rgba(0,0,0,0.34)' : 'none',
        border: 0, borderRadius: look.chip ? '50%' : '8px',
        color: look.ink, opacity: rest,
        transition: 'opacity 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1)',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
      onMouseLeave={(e) => { e.currentTarget.style.opacity = String(rest); e.currentTarget.style.transform = 'scale(1)'; }}
      onMouseDown={(e) => { if (!reduced) e.currentTarget.style.transform = 'scale(0.92)'; }}
      onMouseUp={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
      onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) e.currentTarget.style.opacity = '1'; }}
      onBlur={(e) => { e.currentTarget.style.opacity = String(rest); }}
    >
      <X size={look.chip ? 13 : 14} strokeWidth={2} color="currentColor" />
    </button>
  );
};
