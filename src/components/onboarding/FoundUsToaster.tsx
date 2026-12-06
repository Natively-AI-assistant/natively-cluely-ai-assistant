// src/components/onboarding/FoundUsToaster.tsx
//
// "Where did you find us?" (2026-12-06): asked in the launcher of a new
// install, on the first launch right after Plans. One tap from fixed sources
// (src/lib/cards/foundUs.mjs), or "Not now", or "Don't ask again".
//
// Presentational: the onboarding orchestrator decides when it opens. The
// host (OrchestratedToasterHost) is told the choice the moment it is made
// (onChoice: it sends the one found_us event and records the card outcome)
// and, separately, when the card has finished closing (onClose). Escape, the backdrop and the close button are
// "Not now".
//
// The "What's stopping you?" card's shell, type and size
// (PurchaseReasonToaster.tsx), on purpose: 520 px wide, and twelve sources in
// three columns make the same four rows as its eight answers in two, so the
// card is no bigger. It pours out of, and back into, the bottom of the window
// like every other popup (GenieModal).
//
// Each source carries its real logo, in the card's ink at rest and in its brand
// colour under the pointer, so the grid is scanned by shape before it is read.
// A tap is seen to land: the tile fills, a check draws, the rest fade, and
// only then does the card pour away (a beat with reduced motion).
import React, { useState, useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { X, Check, Users, Compass } from 'lucide-react';
import {
  SiGoogle, SiClaude, SiPerplexity, SiGooglegemini, SiReddit, SiYoutube, SiX, SiGithub, SiInstagram,
} from 'react-icons/si';
import { BrandMark } from '../ui/BrandMark';
import { GenieModal } from '../ui/GenieModal';
import { useResolvedTheme } from '../../hooks/useResolvedTheme';
import { useT } from '../../i18n';
import { foundUsOrder } from '../../lib/cards/foundUs.mjs';
import type { FoundUsSource } from '../../lib/cards/foundUs.mjs';

export type FoundUsChoice =
  | { outcome: 'answered'; source: FoundUsSource }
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

/**
 * Each source's mark: the real logo (Simple Icons via react-icons, OpenAI's from
 * the app's vendored provider logos), drawn in the card's ink at rest so the
 * grid reads as one quiet family, and in the brand's own colour while pointed
 * at. Monochrome brands (OpenAI, X, GitHub) keep the ink. Never an emoji.
 */
const MARKS: Record<FoundUsSource, { Icon: React.FC<{ size?: number }>; brand?: string }> = {
  google:     { Icon: SiGoogle, brand: '#4285F4' },
  chatgpt:    { Icon: ({ size }) => <BrandMark provider="openai" size={size} /> },
  claude:     { Icon: SiClaude, brand: '#D97757' },
  perplexity: { Icon: SiPerplexity, brand: '#1FB8CD' },
  gemini:     { Icon: SiGooglegemini, brand: '#8E75B2' },
  reddit:     { Icon: SiReddit, brand: '#FF4500' },
  youtube:    { Icon: SiYoutube, brand: '#FF0000' },
  x:          { Icon: SiX },
  github:     { Icon: SiGithub },
  instagram:  { Icon: SiInstagram, brand: '#E4405F' },
  friend:     { Icon: ({ size }) => <Users size={size} strokeWidth={2} /> },
  other:      { Icon: ({ size }) => <Compass size={size} strokeWidth={2} /> },
};
const MARK_SIZE = 14;

/** How a tile looks once one has been tapped: the pick, or one of the rest. */
type Pick = 'none' | 'picked' | 'other';

/**
 * One answer: the Support card's outlined button, with the source's mark. A
 * tap fills it with the ink and draws a check; the others fade back. Hover,
 * press and colour only: nothing moves the layout.
 */
const AnswerButton: React.FC<{
  source: FoundUsSource; label: string; ink: Ink; isLight: boolean; reduced: boolean; pick: Pick; onPick: () => void;
}> = ({ source, label, ink, isLight, reduced, pick, onPick }) => {
  const [hover, setHover] = useState(false);
  const [pressed, setPressed] = useState(false);
  const picked = pick === 'picked';
  const active = (hover && pick === 'none') || picked;
  const dur = active ? CTA_IN : CTA_OUT;
  const { Icon, brand } = MARKS[source];
  const rest = isLight ? 'rgba(11,16,32,0.84)' : 'rgba(255,255,255,0.88)';
  const fill = isLight ? '#0B1020' : '#F2F2F4';
  const onFill = isLight ? '#F7F8FC' : '#1C1C1E';
  const textColor = picked ? onFill : active ? ink.strong : rest;
  const markColor = picked ? onFill : (hover && pick === 'none' && brand) ? brand : (active ? ink.strong : ink.quiet);
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={pick !== 'none'}
      aria-pressed={picked}
      onPointerEnter={e => { if (e.pointerType === 'mouse') setHover(true); }}
      onPointerLeave={() => { setHover(false); setPressed(false); }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setHover(true); }}
      onBlur={() => setHover(false)}
      style={{
        position: 'relative',
        display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '8px',
        width: '100%', minWidth: 0, textAlign: 'left',
        padding: '9px 12px',
        borderRadius: '9px',
        border: `1px solid ${picked ? fill : isLight
          ? (active ? 'rgba(11,16,32,0.46)' : 'rgba(11,16,32,0.22)')
          : (active ? 'rgba(255,255,255,0.44)' : 'rgba(255,255,255,0.24)')}`,
        background: picked ? fill : isLight
          ? (active ? 'rgba(11,16,32,0.04)' : 'rgba(11,16,32,0)')
          : (active ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0)'),
        opacity: pick === 'other' ? 0.38 : 1,
        outline: 'none',
        cursor: pick === 'none' ? 'pointer' : 'default',
        fontFamily: FONT,
        fontSize: '13px', fontWeight: 500, letterSpacing: '-0.01em',
        color: textColor,
        transform: pressed && !reduced && pick === 'none' ? 'scale(0.97)' : 'none',
        transition:
          `border-color ${dur}ms ${EASE_CSS}, background-color ${dur}ms ${EASE_CSS},`
          + ` color ${dur}ms ${EASE_CSS}, opacity 240ms ${EASE_CSS}, transform 120ms ${EASE_CSS}`,
      }}
    >
      <span aria-hidden="true" style={{
        display: 'inline-flex', flex: 'none', width: MARK_SIZE, height: MARK_SIZE,
        alignItems: 'center', justifyContent: 'center',
        color: markColor, transition: `color ${dur}ms ${EASE_CSS}`,
      }}>
        <Icon size={MARK_SIZE} />
      </span>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      {picked && (
        <motion.span
          aria-hidden="true"
          initial={reduced ? false : { opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
          style={{ marginLeft: 'auto', display: 'inline-flex', flex: 'none' }}
        >
          <Check size={13} strokeWidth={2.4} />
        </motion.span>
      )}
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

interface FoundUsToasterProps {
  isOpen: boolean;
  /** The choice, the moment it is made: an answer, "Not now" or "Don't ask again". Called once. */
  onChoice: (choice: FoundUsChoice) => void;
  /** The card has finished closing (after onChoice). */
  onClose: () => void;
  className?: string;
}

export const FoundUsToaster: React.FC<FoundUsToasterProps> = ({ isOpen, onChoice, onClose, className }) => {
  const t = useT();
  const reduced = useReducedMotion() ?? false;
  const isLight = useResolvedTheme() === 'light';
  const INK = isLight ? INK_LIGHT : INK_DARK;

  // The choice is reported at once (onChoice). The orchestrator unmounts this
  // the moment it hears "dismissed", so the card closes itself first and says
  // it has closed (onClose) once the genie has played. The first choice wins:
  // a second tap during the close sends nothing more.
  const [open, setOpen] = useState(true);
  // Shuffled once per showing, "Elsewhere" last (foundUs.mjs).
  const [answers] = useState(() => foundUsOrder());
  const choiceRef = useRef<FoundUsChoice | null>(null);
  const [picked, setPicked] = useState<FoundUsSource | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  const choose = (choice: FoundUsChoice) => {
    if (choiceRef.current) return;
    choiceRef.current = choice;
    onChoice(choice);
    if (choice.outcome !== 'answered') { setOpen(false); return; }
    // The tap is seen to land (the tile fills, a check draws) before the card
    // pours away; with reduced motion only a beat.
    setPicked(choice.source);
    closeTimer.current = setTimeout(() => setOpen(false), reduced ? 140 : 460);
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
      label="FoundUsToaster"
      zIndex={9999}
      onBackdropClick={notNow}
      onClosed={() => { if (choiceRef.current) onClose(); }}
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
        'aria-labelledby': 'found-us-title',
        'aria-describedby': 'found-us-desc',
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

        <motion.h2 variants={ITEM} id="found-us-title" style={{
          fontSize: '34px', fontWeight: 300,
          letterSpacing: '-0.032em', lineHeight: 1.08,
          margin: '0 0 20px', color: INK.strong,
        }}>
          {t('Where did you find us?')}
        </motion.h2>

        <motion.p variants={ITEM} id="found-us-desc" style={{
          fontSize: '13.5px', lineHeight: 1.55, letterSpacing: '-0.008em',
          color: INK.body, margin: 0, maxWidth: '360px',
          textWrap: 'pretty',
        } as React.CSSProperties}>
          {t('One tap tells us where to keep showing up for people like you.')}
        </motion.p>

        <motion.div variants={ITEM} style={{
          marginTop: '26px',
          display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px',
        }}>
          {answers.map(({ source, label }) => (
            <AnswerButton
              key={source}
              source={source}
              pick={picked === null ? 'none' : picked === source ? 'picked' : 'other'}
              label={t(label)}
              ink={INK}
              isLight={isLight}
              reduced={reduced}
              onPick={() => choose({ outcome: 'answered', source })}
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
