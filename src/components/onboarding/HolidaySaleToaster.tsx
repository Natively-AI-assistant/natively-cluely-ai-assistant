// src/components/onboarding/HolidaySaleToaster.tsx
//
// The holiday sale card (Evin, 2026-12-24): up to 35% off the first month of
// Max, Ultra or Unlimited. The Christmas sale until 30 December, then the New
// Year sale until 10 January (src/lib/holidaySale.mjs has the dates and prices).
//
// A promotional card (src/lib/cards/cardPolicy.mjs): the orchestrator raises it
// (stageCatalog.ts) and the card ledger decides when it may come back.
//
// The launcher cards' size and build (DemoVideoToaster): it pours out of the
// bottom of the window (GenieModal), 600 × 474, the words on a flat ground on
// the left, a moving picture in its own inset panel on the right, one outlined
// action and a quiet "Not now".
//
// The checkout link carries the sale's code and hides the code box, so nobody
// types a code or adds another to it. Someone with a Natively key buys onto that
// key (the signed upgrade link, as Settings › Plans does).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { ToasterCta, ToasterTextButton, TOASTER_ACTION_ROW, TOASTER_FONT } from './toasterActions';
import { TOASTER_STAGGER, TOASTER_ITEM, TOASTER_ITEM_REDUCED } from './toasterMotion';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import { GenieModal } from '../ui/GenieModal';
import { CHECKOUT_URLS } from '../../config/urls';
import { withUpgradeLink } from '../../lib/planChangeCopy.mjs';
import { HOLIDAY_SALE_PLANS, saleCheckoutUrl, salePrice, type HolidaySale, type HolidaySalePlanId } from '../../lib/holidaySale.mjs';
import { HOLIDAY_SALE_CODES } from '../../premium';
import { useWindowFocused } from '../../hooks/useWindowFocused';
import { HolidayScene } from './holiday/HolidayScene';

const EASE_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';

const EYEBROW: Record<HolidaySale, string> = {
  christmas: 'Christmas sale until 30 December',
  newyear: 'New Year sale until 10 January',
};

/** The panel's ground, for the moment before its picture has decoded. */
const PANEL: Record<HolidaySale, string> = { christmas: '#08281F', newyear: '#0D1238' };

const BUY_URL: Record<HolidaySalePlanId, string> = {
  max: CHECKOUT_URLS.apiMax,
  ultra: CHECKOUT_URLS.apiUltra,
  unlimited: CHECKOUT_URLS.apiUnlimited,
};

const DARK = {
  card: '#1C1C1E', scrim: 'rgba(0,0,0,0.80)', shadow: '0 40px 90px -30px rgba(0,0,0,0.85)',
  edge: 'inset 0 0 0 1px rgba(255,255,255,0.08), inset 0 1px 0 rgba(255,255,255,0.06)', panelEdge: 'none',
  strong: '#F2F2F4', quiet: 'rgba(255,255,255,0.58)', faint: 'rgba(255,255,255,0.52)',
  picked: 'rgba(255,255,255,0.07)', ring: 'rgba(255,255,255,0.34)', error: '#FCA5A5',
  accent: { christmas: '#F0CF86', newyear: '#BDC0FF' },
};
const LIGHT = {
  card: '#F7F8FC', scrim: 'rgba(10,10,18,0.30)', shadow: '0 30px 70px -28px rgba(16,24,40,0.40)',
  edge: 'inset 0 0 0 1px rgba(11,16,32,0.10), inset 0 1px 0 rgba(255,255,255,0.80)', panelEdge: 'inset 0 0 0 1px rgba(11,16,32,0.07)',
  strong: '#0B1020', quiet: 'rgba(11,16,32,0.66)', faint: 'rgba(11,16,32,0.60)',
  picked: 'rgba(11,16,32,0.055)', ring: 'rgba(11,16,32,0.34)', error: '#B42318',
  accent: { christmas: '#A8182A', newyear: '#4F4BB8' },
};

interface Props {
  isOpen: boolean;
  sale: HolidaySale;
  /** A Natively API key is saved: the purchase goes onto it. */
  hasNativelyKey: boolean;
  /** Why it closed, for the host's card ledger: 'acted' once the checkout opened, else nothing. */
  onDismiss: (reason?: 'acted') => void;
}

export const HolidaySaleToaster: React.FC<Props> = ({ isOpen, sale, hasNativelyKey, onDismiss }) => {
  const [picked, setPicked] = useState(0);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  // The card has poured out: only then does the picture start to move.
  const [landed, setLanded] = useState(false);
  // And only while this window has the focus: nobody watches a card behind another app.
  const windowFocused = useWindowFocused(isOpen);
  const rowsRef = useRef<(HTMLButtonElement | null)[]>([]);
  const openingRef = useRef(false);
  const reduced = useReducedMotion() ?? false;
  const isLight = useResolvedTheme() === 'light';
  const LOOK = isLight ? LIGHT : DARK;
  const plan = HOLIDAY_SALE_PLANS[picked];

  // Starts closed, so the first thing the card does is pour out.
  const [visible, setVisible] = useState(false);
  useEffect(() => { setVisible(isOpen); }, [isOpen]);

  // The orchestrator unmounts this the moment it hears "dismissed", so every
  // way out closes the card first (the genie) and reports from onClosed.
  const afterCloseRef = useRef<(() => void) | null>(null);
  const closeThen = useCallback((after: () => void) => {
    if (afterCloseRef.current) return;
    afterCloseRef.current = after;
    setVisible(false);
  }, []);

  // ✕, Escape, backdrop and "Not now" are a "later": the ledger counts it.
  const handleDismiss = useCallback(() => closeThen(() => onDismiss()), [closeThen, onDismiss]);

  const handleBuy = async () => {
    // One checkout per press, also while the upgrade link is being fetched, and none once closing.
    if (openingRef.current || afterCloseRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setOpenFailed(false);
    let opened = false;
    try {
      const link = saleCheckoutUrl(BUY_URL[plan.id], HOLIDAY_SALE_CODES[plan.id]);
      if (link) {
        // The signed token puts the purchase on the key they have, even with
        // another email. Any failure opens the plain sale link: the server then
        // matches the purchase by email.
        const upgrade = hasNativelyKey
          ? await window.electronAPI?.getNativelyUpgradeLink?.('plan').catch(() => null)
          : null;
        // Closed while that was being fetched: they changed their mind.
        if (afterCloseRef.current) return;
        opened = (await window.electronAPI?.openExternal?.(withUpgradeLink(link, upgrade), { surface: 'holiday_sale' }))?.ok === true;
      }
    } catch (e) {
      console.warn('[HolidaySaleToaster] openExternal failed:', e);
    } finally {
      openingRef.current = false;
      if (!opened) setOpening(false);
    }
    // Opened: the checkout is in the browser. Not opened: stay, say so, record nothing.
    if (opened) closeThen(() => onDismiss('acted'));
    else setOpenFailed(true);
  };

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') handleDismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, handleDismiss]);

  // A radio group: one stop for Tab, the arrow keys move the choice.
  const onRowsKey = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (picked + step + HOLIDAY_SALE_PLANS.length) % HOLIDAY_SALE_PLANS.length;
    setPicked(next);
    rowsRef.current[next]?.focus();
  };

  const item = reduced ? TOASTER_ITEM_REDUCED : TOASTER_ITEM;

  return (
    <GenieModal
      open={visible}
      label="HolidaySaleToaster"
      // The picture moves, so one kept from last time would pour out the wrong moment.
      keepPictures={false}
      zIndex={9998}
      onBackdropClick={handleDismiss}
      onOpened={() => setLanded(true)}
      onClosed={() => { const after = afterCloseRef.current; afterCloseRef.current = null; after?.(); }}
      backdropStyle={{ background: LOOK.scrim }}
      padding={16}
      wrapStyle={{ width: '600px', maxWidth: '100%' }}
      cardStyle={{
        background: LOOK.card,
        boxShadow: `${LOOK.edge}, ${LOOK.shadow}`,
        fontFamily: TOASTER_FONT,
        WebkitFontSmoothing: 'antialiased',
      } as React.CSSProperties}
      cardProps={{
        role: 'dialog',
        'aria-modal': true,
        'aria-labelledby': 'holiday-sale-title',
        'aria-describedby': 'holiday-sale-terms',
      }}
      shadow={LOOK.shadow}
      radius={20}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 40%', alignItems: 'stretch', minHeight: '474px' }}>
        <motion.div
          variants={TOASTER_STAGGER} initial={reduced ? 'hidden' : false} animate="show"
          style={{ display: 'flex', flexDirection: 'column', minWidth: 0, padding: '40px 28px 34px 40px' }}
        >
          <motion.div variants={item} style={{
            fontSize: '12px', fontWeight: 500, letterSpacing: '-0.005em', lineHeight: '15px', color: LOOK.quiet, margin: '0 0 22px',
          }}>
            {EYEBROW[sale]}
          </motion.div>

          <motion.h2 variants={item} id="holiday-sale-title" style={{
            fontSize: '34px', fontWeight: 300, letterSpacing: '-0.032em', lineHeight: 1.08, margin: 0, color: LOOK.strong,
          }}>
            Up to 35% off
            <br />
            your first month
          </motion.h2>

          {/* Pulled out by the rows' own padding, so the radios line up with the heading. */}
          <motion.div
            variants={item} role="radiogroup" aria-label="Plan" onKeyDown={onRowsKey}
            style={{ display: 'flex', flexDirection: 'column', gap: '2px', margin: '18px -12px 0 -11px' }}
          >
            {HOLIDAY_SALE_PLANS.map((p, i) => {
              const on = i === picked;
              return (
                <button
                  key={p.id}
                  ref={el => { rowsRef.current[i] = el; }}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={`${p.name}, ${p.pct}% off, ${salePrice(p.now)} instead of ${salePrice(p.was)} for the first month`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setPicked(i)}
                  style={{
                    display: 'flex', alignItems: 'center', width: '100%', height: '38px', boxSizing: 'border-box',
                    padding: '0 12px 0 11px', margin: 0, border: 0, borderRadius: '10px', outline: 'none',
                    background: on ? LOOK.picked : 'transparent',
                    fontFamily: TOASTER_FONT, textAlign: 'left', whiteSpace: 'nowrap', cursor: 'pointer',
                    transition: `background-color 200ms ${EASE_CSS}`,
                  }}
                >
                  <span style={{
                    flex: 'none', width: '14px', height: '14px', boxSizing: 'border-box', borderRadius: '999px',
                    border: on ? `4.5px solid ${LOOK.strong}` : `1.5px solid ${LOOK.ring}`,
                    transition: `border 200ms ${EASE_CSS}`,
                  }} />
                  <span style={{ marginLeft: '11px', fontSize: '13.5px', fontWeight: 500, letterSpacing: '-0.01em', color: LOOK.strong }}>{p.name}</span>
                  <span style={{ marginLeft: '8px', fontSize: '12px', fontWeight: 500, letterSpacing: '-0.005em', color: LOOK.accent[sale] }}>{p.pct}% off</span>
                  <span style={{ marginLeft: 'auto', paddingLeft: '8px', fontSize: '12.5px', color: LOOK.faint, textDecoration: 'line-through', fontVariantNumeric: 'tabular-nums' }}>{salePrice(p.was)}</span>
                  <span style={{ marginLeft: '8px', minWidth: '45px', textAlign: 'right', fontSize: '13.5px', fontWeight: 500, letterSpacing: '-0.01em', color: LOOK.strong, fontVariantNumeric: 'tabular-nums' }}>{salePrice(p.now)}</span>
                </button>
              );
            })}
          </motion.div>

          <motion.p variants={item} id="holiday-sale-terms" style={{
            fontSize: '12px', lineHeight: 1.5, letterSpacing: '-0.004em', color: LOOK.quiet,
            margin: '13px 0 0', maxWidth: '292px', textWrap: 'pretty',
          } as React.CSSProperties}>
            First month only, no other codes. It then renews monthly at the regular
            price unless you cancel first. Sale orders and renewals are not refundable.
          </motion.p>

          {/* marginTop: auto pins the actions to the bottom of the column. */}
          <motion.div variants={item} style={{ ...TOASTER_ACTION_ROW, paddingTop: '18px' }}>
            {openFailed && (
              <p role="alert" style={{ flexBasis: '100%', margin: '0 0 -10px', fontSize: '12px', lineHeight: 1.45, color: LOOK.error }}>
                Couldn't open your browser. Please try again.
              </p>
            )}
            <ToasterCta isLight={isLight} label={opening ? 'Opening checkout' : `Get ${plan.name}`} onClick={handleBuy} busy={opening} open={visible} />
            <ToasterTextButton isLight={isLight} label="Not now" onClick={handleDismiss} />
          </motion.div>
        </motion.div>

        <div style={{ display: 'flex', padding: '8px 8px 8px 0' }}>
          <div style={{ position: 'relative', flex: 1, borderRadius: '14px', overflow: 'hidden', background: PANEL[sale] }}>
            <HolidayScene sale={sale} running={visible && landed && windowFocused} reduced={reduced} />
            <div aria-hidden style={{ position: 'absolute', inset: 0, borderRadius: '14px', boxShadow: LOOK.panelEdge, pointerEvents: 'none' }} />
            {/* Close on the picture, like the other cards': no disc behind it, a
                soft dark shadow keeps the white X readable over a burst. */}
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close"
              style={{
                position: 'absolute', top: '8px', right: '8px', zIndex: 2,
                width: '28px', height: '28px', padding: 0, border: 0, borderRadius: '999px',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'none', color: '#FFFFFF', cursor: 'pointer', opacity: 0.86, outline: 'none',
                filter: 'drop-shadow(0 1px 2px rgba(11,16,32,0.55)) drop-shadow(0 0 6px rgba(11,16,32,0.35))',
                transition: `opacity 180ms ${EASE_CSS}, transform 160ms ${EASE_CSS}`,
              }}
              onMouseEnter={e => { e.currentTarget.style.opacity = '1'; }}
              onMouseLeave={e => { e.currentTarget.style.opacity = '0.86'; e.currentTarget.style.transform = 'scale(1)'; }}
              onMouseDown={e => { e.currentTarget.style.transform = 'scale(0.92)'; }}
              onMouseUp={e => { e.currentTarget.style.transform = 'scale(1)'; }}
            >
              <X size={14} strokeWidth={2} color="currentColor" />
            </button>
          </div>
        </div>
      </div>
    </GenieModal>
  );
};

export default HolidaySaleToaster;
