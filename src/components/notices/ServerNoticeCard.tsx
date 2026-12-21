// src/components/notices/ServerNoticeCard.tsx
//
// A message the server signed (2026-12-20), drawn in the frame of the
// permissions card: 600 x 440, centred over a dimmed window, pouring out of
// the window's bottom edge like every other popup (GenieModal). With a side
// panel it is the permissions card's 60/40 split, the panel inset 8px with
// its own radius; without one the words take the full width.
//
// Presentational. The host (OrchestratedToasterHost) decides when it opens,
// records what happened and carries out the buttons. This file only draws,
// and only what prepareNotice (src/lib/notices/noticeView.mjs) passed: the
// payload is validated again here, and every picture must be a data: URL
// main handed over. A payload that fails is not drawn at all; the host hears
// onRenderFailed and reports render_failed.
//
// Same on macOS and Windows: no platform input at all.

import React, { useEffect, useId, useMemo, useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { GenieModal } from '../ui/GenieModal';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import type { RendererNotice } from '../../types/electron';
import type { NoticeButton } from '../../lib/notices/noticeSchema.mjs';
import { prepareNotice, spacingGap, inkOn, panelColor } from '../../lib/notices/noticeView.mjs';
import { NoticeBlockView, NOTICE_FONT, type BlockContext } from './noticeBlocks';

const CARD_H = 440;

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
  // this script does not show its hover look (data-notice-scripted-focus,
  // cleared on blur); a keyboard focus later still does.
  const cardRef = useRef<HTMLDivElement | null>(null);
  const focusIntoCard = () => {
    const card = cardRef.current;
    if (!card) return;
    const target = card.querySelector<HTMLElement>('button[data-notice-primary]') ?? card;
    try {
      if (target !== card) target.dataset.noticeScriptedFocus = '1';
      target.focus({ preventScroll: true });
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
  const gap = spacingGap(style.spacing);
  const firstHeading = blocks.findIndex((b) => b.type === 'heading');
  const content = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.type !== 'buttons');
  const actions = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.type === 'buttons');
  const ctx = (i: number): BlockContext => ({
    palette, align, images, reduced, onButton: press,
    headingId: i === firstHeading ? headingId : undefined,
  });
  const shadow = isLight ? SHADOW_LIGHT : SHADOW_DARK;
  const view = `notice:${payload.campaign_id}`;

  // The close sits on the panel when there is one, as on the permissions and
  // support cards; the panel's own colour decides its ink. On a picture of
  // unknown brightness it gets a small dark chip so it reads on any image.
  // A colour panel may give a second colour for the dark theme (color_dark).
  const panelFill = panelColor(panel, isLight ? 'light' : 'dark');
  const closeLook: CloseLook = !panel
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
      <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch', height: `${CARD_H}px` }}>
        {!panel && <CloseButton look={closeLook} onClick={close} inset={16} />}

        {/* The words. Overflow is cut, never scrolled, and the buttons are
            pinned to the bottom (marginTop auto), so long text cannot push
            them out of the card. */}
        <div style={{
          flex: panel ? '1 1 60%' : '1 1 100%', minWidth: 0,
          padding: panel ? '40px 28px 32px 40px' : '40px 48px 32px 40px',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          textAlign: align, alignItems,
        }}>
          <div style={{
            flex: '1 1 auto', minHeight: 0, alignSelf: 'stretch', overflow: 'hidden',
            display: 'flex', flexDirection: 'column', gap: `${gap}px`, alignItems,
          }}>
            {content.map(({ b, i }) => <NoticeBlockView key={i} block={b} ctx={ctx(i)} />)}
          </div>
          {actions.length > 0 && (
            <div style={{
              marginTop: 'auto', paddingTop: '22px', alignSelf: 'stretch', flex: 'none',
              display: 'flex', flexDirection: 'column', gap: '10px', alignItems,
            }}>
              {actions.map(({ b, i }) => <NoticeBlockView key={i} block={b} ctx={ctx(i)} />)}
            </div>
          )}
        </div>

        {panel && (
          <div style={{ flex: '0 0 40%', padding: '8px 8px 8px 0', display: 'flex' }}>
            <div style={{
              position: 'relative', flex: 1,
              borderRadius: '14px', overflow: 'hidden',
              background: panelFill ?? (isLight ? '#EEEFF2' : 'rgba(0,0,0,0.3)'),
              boxShadow: isLight ? 'inset 0 0 0 1px rgba(11,16,32,0.07)' : 'none',
            }}>
              {panel.kind === 'image' && <PanelImage dataUrl={images[panel.image_id]} />}
              <CloseButton look={closeLook} onClick={close} inset={8} />
            </div>
          </div>
        )}
      </div>
    </GenieModal>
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

const CloseButton: React.FC<{ look: CloseLook; onClick: () => void; inset: number }> = ({ look, onClick, inset }) => {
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
        transition: 'opacity 200ms',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
      onMouseLeave={(e) => { e.currentTarget.style.opacity = String(rest); }}
      onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) e.currentTarget.style.opacity = '1'; }}
      onBlur={(e) => { e.currentTarget.style.opacity = String(rest); }}
    >
      <X size={look.chip ? 13 : 14} strokeWidth={2} color="currentColor" />
    </button>
  );
};
