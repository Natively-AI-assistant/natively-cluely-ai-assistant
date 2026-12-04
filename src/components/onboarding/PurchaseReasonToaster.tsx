// src/components/onboarding/PurchaseReasonToaster.tsx
//
// "What's stopping you?" (2026-12-04, pricing telemetry): asked in the
// launcher of an install that opened a checkout and did not pay. One tap from
// fixed answers (src/lib/cards/purchaseReason.mjs), or "Not now", or "Don't
// ask again".
//
// Presentational: the onboarding orchestrator decides when it opens, and on
// close the host (OrchestratedToasterHost) records the card outcome and sends
// the one purchase_reason event. Escape, the backdrop and the close button
// are "Not now".
//
// The Support card's shell and type (SupportToaster.tsx): the same flat
// ground, ink, shadow, outlined buttons and quiet text buttons. No image
// panel: the answers are the content. It pours out of, and back into, the
// bottom of the window like every other popup (GenieModal).
import React, { useState, useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { X } from 'lucide-react';
import { GenieModal } from '../ui/GenieModal';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import { useT } from '../../i18n';
import { PURCHASE_REASON_ANSWERS } from '../../lib/cards/purchaseReason.mjs';
import type { PurchaseReason } from '../../lib/cards/purchaseReason.mjs';

export type PurchaseReasonChoice =
  | { outcome: 'answered'; answer: PurchaseReason }
  | { outcome: 'dismissed' }
  | { outcome: 'never' };

// ─── Tokens (the Support card's, on purpose: the cards read as one family) ───
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';

const INK_DARK = {
  strong: '#F2F2F4',
  body:   'rgba(255,255,255,0.66)',
  quiet:  'rgba(255,255,255,0.52)',
  faint:  'rgba(255,255,255,0.48)',
};
const INK_LIGHT = {
  strong: '#0B1020',
  body:   'rgba(11,16,32,0.68)',
  quiet:  'rgba(11,16,32,0.66)',
  faint:  'rgba(11,16,32,0.58)',
};

const EASE_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';
const CTA_IN  = 420;
const CTA_OUT = 280;

const SHADOW_LIGHT = '0 30px 70px -28px rgba(16,24,40,0.40)';
const SHADOW_DARK  = '0 40px 90px -30px rgba(0,0,0,0.85)';

const STAGGER = { hidden: {}, show: { transition: { staggerChildren: 0.05 } } };
const ITEM = {
  hidden: { opacity: 0 },
  show:   { opacity: 1, transition: { duration: 0.3 } },
};

type Ink = typeof INK_DARK;

/** One answer: the Support card's outlined button, without the arrow. */
const AnswerButton: React.FC<{ label: string; ink: Ink; isLight: boolean; reduced: boolean; onPick: () => void }> = ({
  label, ink, isLight, reduced, onPick,
}) => {
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(false);
  const dur = active ? CTA_IN : CTA_OUT;
  return (
    <button
      type="button"
      onClick={onPick}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setActive(true); }}
      onPointerLeave={() => { setActive(false); setPressed(false); }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setActive(true); }}
      onBlur={() => setActive(false)}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'flex-start',
        width: '100%', textAlign: 'left',
        padding: '9px 14px',
        borderRadius: '9px',
        border: `1px solid ${isLight
          ? (active ? 'rgba(11,16,32,0.46)' : 'rgba(11,16,32,0.22)')
          : (active ? 'rgba(255,255,255,0.44)' : 'rgba(255,255,255,0.24)')}`,
        background: isLight
          ? (active ? 'rgba(11,16,32,0.04)' : 'rgba(11,16,32,0)')
          : (active ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0)'),
        outline: 'none',
        cursor: 'pointer',
        fontFamily: FONT,
        fontSize: '13px', fontWeight: 500, letterSpacing: '-0.01em',
        color: active ? ink.strong : (isLight ? 'rgba(11,16,32,0.84)' : 'rgba(255,255,255,0.88)'),
        transform: pressed && !reduced ? 'scale(0.97)' : 'none',
        transition:
          `border-color ${dur}ms ${EASE_CSS}, background-color ${dur}ms ${EASE_CSS},`
          + ` color ${dur}ms ${EASE_CSS}, transform 120ms ${EASE_CSS}`,
      }}
    >
      {label}
    </button>
  );
};

/** "Not now" / "Don't ask again": the Support card's quiet text button. */
const QuietButton: React.FC<{ ink: Ink; onClick: () => void; children: React.ReactNode }> = ({ ink, onClick, children }) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      background: 'none', border: 0, padding: '9px 0', outline: 'none',
      cursor: 'pointer', fontFamily: FONT,
      fontSize: '13px', fontWeight: 500, letterSpacing: '-0.008em',
      color: ink.faint,
      transition: `color 200ms ${EASE_CSS}`,
    }}
    onMouseEnter={e => (e.currentTarget.style.color = ink.body)}
    onMouseLeave={e => (e.currentTarget.style.color = ink.faint)}
    onFocus={e => (e.currentTarget.style.color = ink.body)}
    onBlur={e => (e.currentTarget.style.color = ink.faint)}
  >
    {children}
  </button>
);

interface PurchaseReasonToasterProps {
  isOpen: boolean;
  /** How it closed, once the genie has played: an answer, "Not now" or "Don't ask again". Called once. */
  onClose: (choice: PurchaseReasonChoice) => void;
  className?: string;
}

export const PurchaseReasonToaster: React.FC<PurchaseReasonToasterProps> = ({ isOpen, onClose, className }) => {
  const t = useT();
  const reduced = useReducedMotion() ?? false;
  const isLight = useResolvedTheme() === 'light';
  const INK = isLight ? INK_LIGHT : INK_DARK;

  // The orchestrator unmounts this the moment it hears "dismissed", so the
  // card closes itself first and reports once the genie has played. The first
  // choice wins: a second tap during the close sends nothing more.
  const [open, setOpen] = useState(true);
  const choiceRef = useRef<PurchaseReasonChoice | null>(null);
  const choose = (choice: PurchaseReasonChoice) => {
    if (choiceRef.current) return;
    choiceRef.current = choice;
    setOpen(false);
  };
  const notNow = () => choose({ outcome: 'dismissed' });

  // Escape is "Not now", like every other card in the onboarding set.
  useEffect(() => {
    if (!isOpen || !open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') notNow(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, open]);

  return (
    <GenieModal
      open={isOpen && open}
      label="PurchaseReasonToaster"
      zIndex={9999}
      onBackdropClick={notNow}
      onClosed={() => { if (choiceRef.current) onClose(choiceRef.current); }}
      backdropStyle={{ background: isLight ? 'rgba(10,10,18,0.30)' : 'rgba(0,0,0,0.80)' }}
      padding={16}
      wrapStyle={{ width: '520px', maxWidth: '100%' }}
      cardClassName={className}
      cardStyle={{
        background: isLight ? '#F7F8FC' : '#1C1C1E',
        boxShadow: isLight
          ? 'inset 0 0 0 1px rgba(11,16,32,0.10), inset 0 1px 0 rgba(255,255,255,0.80), ' + SHADOW_LIGHT
          : 'inset 0 0 0 1px rgba(255,255,255,0.08), inset 0 1px 0 rgba(255,255,255,0.06), ' + SHADOW_DARK,
        fontFamily: FONT,
        WebkitFontSmoothing: 'antialiased',
      } as React.CSSProperties}
      cardProps={{
        role: 'dialog',
        'aria-modal': true,
        'aria-labelledby': 'purchase-reason-title',
        'aria-describedby': 'purchase-reason-desc',
      }}
      shadow={isLight ? SHADOW_LIGHT : SHADOW_DARK}
      radius={20}
    >
      <motion.div
        variants={STAGGER} initial={reduced ? 'hidden' : false} animate="show"
        style={{ position: 'relative', padding: '40px 40px 30px', display: 'flex', flexDirection: 'column' }}
      >
        <button
          type="button"
          onClick={notNow}
          aria-label={t('Close')}
          style={{
            position: 'absolute', top: '12px', right: '12px',
            width: '30px', height: '30px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 0, cursor: 'pointer', outline: 'none',
            background: 'none', border: 0, borderRadius: '8px',
            color: INK.faint,
            transition: `color 180ms ${EASE_CSS}, transform 160ms ${EASE_CSS}`,
          }}
          onMouseEnter={e => { e.currentTarget.style.color = INK.strong; }}
          onMouseLeave={e => { e.currentTarget.style.color = INK.faint; e.currentTarget.style.transform = 'scale(1)'; }}
          onMouseDown={e => { e.currentTarget.style.transform = 'scale(0.92)'; }}
          onMouseUp={e => { e.currentTarget.style.transform = 'scale(1)'; }}
        >
          <X size={14} strokeWidth={2} color="currentColor" />
        </button>

        <motion.div variants={ITEM} style={{
          fontSize: '12px', fontWeight: 500, letterSpacing: '-0.005em',
          color: INK.quiet, margin: '0 0 22px',
        }}>
          {t('Quick question')}
        </motion.div>

        <motion.h2 variants={ITEM} id="purchase-reason-title" style={{
          fontSize: '34px', fontWeight: 300,
          letterSpacing: '-0.032em', lineHeight: 1.08,
          margin: '0 0 20px', color: INK.strong,
        }}>
          {t("What's stopping you?")}
        </motion.h2>

        <motion.p variants={ITEM} id="purchase-reason-desc" style={{
          fontSize: '13.5px', lineHeight: 1.55, letterSpacing: '-0.008em',
          color: INK.body, margin: 0, maxWidth: '360px',
          textWrap: 'pretty',
        } as React.CSSProperties}>
          {t('You opened a checkout and did not finish it. One tap tells us what got in the way.')}
        </motion.p>

        <motion.div variants={ITEM} style={{
          marginTop: '26px',
          display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px',
        }}>
          {PURCHASE_REASON_ANSWERS.map(({ answer, label }) => (
            <AnswerButton
              key={answer}
              label={t(label)}
              ink={INK}
              isLight={isLight}
              reduced={reduced}
              onPick={() => choose({ outcome: 'answered', answer })}
            />
          ))}
        </motion.div>

        <motion.div variants={ITEM} style={{
          paddingTop: '22px',
          display: 'flex', alignItems: 'center', gap: '22px', flexWrap: 'wrap',
        }}>
          <QuietButton ink={INK} onClick={notNow}>{t('Not now')}</QuietButton>
          <QuietButton ink={INK} onClick={() => choose({ outcome: 'never' })}>{t("Don't ask again")}</QuietButton>
        </motion.div>
      </motion.div>
    </GenieModal>
  );
};
