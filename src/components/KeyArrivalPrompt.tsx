// src/components/KeyArrivalPrompt.tsx
//
// "Paid? Your key is in your email." (2026-12-17): someone opened a checkout
// from the app and came back to the launcher. Takes the key right there. A
// question, with an easy way out: more than half of the people who open a
// checkout do not pay. Once for each checkout opened.
//
// It looks like the key card in the email it talks about (natively-api
// lib/emailArt.js): the same scene for the plan they opened, with the place of
// the key left empty. A working key is then printed there, as in the email.
// A card in the hand, so it is the same in the light and the dark theme.
//
// "I have a key" on the Trial ended card opens it too: that card has no close
// and covers Settings, so a key that came later had no place to go (2026-12-26).
//
// Not for a purchase that lands on the key already saved here (src/lib/keyArrival.mjs),
// and not where the checkout is refused: CheckoutHelpPrompt asks there instead.
// The two share useCheckoutReturn.
import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { GenieModal } from './ui/GenieModal';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import { useCheckoutReturn } from '../hooks/useCheckoutReturn';
import { useLanguage, useT } from '../i18n';
import { NativelyWordmark } from './NativelyWordmark';
import { blockedCheckoutHere } from '../lib/checkoutRegion.mjs';
import { KEY_ARRIVAL_MIN_AWAY_MS, keyCardOf, keyIsComing, onKeyAsked, savePastedKey } from '../lib/keyArrival.mjs';
import type { KeyScene } from '../lib/keyArrival.mjs';
import standard from '../assets/cards/key/standard.webp';
import pro from '../assets/cards/key/pro.webp';
import max from '../assets/cards/key/max.webp';
import ultra from '../assets/cards/key/ultra.webp';
import unlimited from '../assets/cards/key/unlimited.webp';
import packLight from '../assets/cards/key/pack-light.webp';
import packHeavy from '../assets/cards/key/pack-heavy.webp';
import './KeyArrivalPrompt.css';

const SCENES: Record<KeyScene, string> = { standard, pro, max, ultra, unlimited, 'pack-light': packLight, 'pack-heavy': packHeavy };

/** The scene, ready to draw: the card pours out of the Dock with it, not without it. */
async function ready(scene: KeyScene): Promise<void> {
  const img = new Image();
  img.src = SCENES[scene];
  await img.decode().catch(() => {});
}

type Phase = 'ask' | 'saving' | 'done';

const SHADOW = '0 32px 80px rgba(10,12,40,0.38), 0 2px 8px rgba(10,12,40,0.18)';

const savedKeys = () => (window.electronAPI?.getSavedKeyKinds?.() ?? Promise.resolve(null)).catch(() => null);

export const KeyArrivalPrompt: React.FC = () => {
  const t = useT();
  const { lang } = useLanguage();
  const isLight = useResolvedTheme() === 'light';
  const [card, setCard] = useState(() => keyCardOf(null));
  const [shown, setShown] = useState(false);
  /** They said they have a key, rather than came back from a checkout. */
  const [asked, setAsked] = useState(false);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('ask');
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** What the card prints of a saved key: how it starts, and its last four characters. */
  const [printed, setPrinted] = useState({ head: '', tail: '' });
  const [proPending, setProPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // What was saved as the checkout opened, to tell a key added since.
  const before = useRef<ReturnType<typeof savedKeys>>(Promise.resolve(null));
  const { closed, showNow } = useCheckoutReturn<{ card: ReturnType<typeof keyCardOf>; asked: boolean }>({
    slot: 'key_arrival',
    minAwayMs: KEY_ARRIVAL_MIN_AWAY_MS,
    opened: () => { before.current = savedKeys(); },
    decide: async (geo, checkout) => {
      if (blockedCheckoutHere(geo)) return null;
      const [then, now] = await Promise.all([before.current, savedKeys()]);
      if (!keyIsComing(checkout, then, now)) return null;
      const theirs = keyCardOf(checkout?.product);
      await ready(theirs.scene);
      return { card: theirs, asked: false };
    },
    show: (what) => {
      setCard(what.card);
      setAsked(what.asked);
      setPhase('ask');
      setPasted('');
      setError(null);
      setShown(true);
      setOpen(true);
    },
  });

  useEffect(() => onKeyAsked(async () => {
    // The plan whose checkout they last opened, for the scene of the email they look for.
    const last = await window.electronAPI?.funnelLastCheckout?.().catch(() => null);
    const theirs = keyCardOf(last?.product);
    await ready(theirs.scene);
    showNow({ card: theirs, asked: true });
  }), [showNow]);

  useEffect(() => {
    if (!open) return;
    // Heard first and kept: Settings or the trial card may be open underneath, and stays.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  useEffect(() => {
    if (!open || phase !== 'done') return;
    const id = window.setTimeout(() => setOpen(false), proPending ? 6000 : 2500);
    return () => window.clearTimeout(id);
  }, [open, phase, proPending]);

  if (!shown) return null;

  const activate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (phase !== 'ask' || !pasted.trim()) return;
    setPhase('saving');
    setError(null);
    const r = await savePastedKey(pasted, window.electronAPI);
    if (r.ok) {
      const natively = pasted.match(/natively_sk_[\w-]+/i)?.[0];
      setPrinted({ head: natively ? 'natively_sk_' : '', tail: (natively ?? pasted.trim()).slice(-4) });
      setPasted('');
      setProPending(r.proPending);
      setPhase('done');
    } else {
      setError(r.error || t("That key didn't work. Check it and try again."));
      setPhase('ask');
    }
  };

  const done = phase === 'done';

  return (
    <GenieModal
      open={open}
      label="KeyArrivalPrompt"
      // Over whatever opened the checkout, like CheckoutHelpPrompt.
      zIndex={2147483100}
      onBackdropClick={() => setOpen(false)}
      onOpened={() => inputRef.current?.focus({ preventScroll: true })}
      onClosed={() => { setShown(false); setPasted(''); closed(); }}
      // A pasted key may be in it: no picture is kept.
      keepPictures={false}
      backdropStyle={{ background: isLight ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.6)' }}
      wrapStyle={{ width: '600px', maxWidth: '92vw' }}
      cardStyle={{ background: 'transparent', boxShadow: SHADOW }}
      cardProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'key-arrival-title', 'aria-describedby': 'key-arrival-desc' }}
      shadow={SHADOW}
      radius={20}
    >
      <div
        lang={lang}
        data-key-arrival={phase}
        data-scene={card.scene}
        data-night={card.night}
        className="key-card"
        style={{ minHeight: 440 }}
      >
        <img aria-hidden alt="" src={SCENES[card.scene]} className="key-card-scene" />
        <div aria-hidden className="key-card-mist" />
        <div aria-hidden className="key-card-light" />

        <div className="key-card-brand">
          <NativelyWordmark height={22} />
          {card.name && <span>{card.name}</span>}
        </div>
        <button type="button" className="key-card-x" onClick={() => setOpen(false)} aria-label={t('Close')}>
          <X size={16} strokeWidth={2} />
        </button>

        <h2 id="key-arrival-title">
          {done ? t("You're all set.") : <><span>{t('Paid?')} </span><span>{t('Your key is in your email.')}</span></>}
        </h2>
        <p id="key-arrival-desc" role={done ? 'status' : undefined}>
          {!done ? t('Find the email with this card, copy your key and paste it below.')
            : proPending ? t('Your key is saved. Natively Pro turns on by itself in a moment.') : t('Your key is saved and Natively is ready.')}
        </p>

        <form onSubmit={activate} noValidate>
          <div className="key-card-line" data-invalid={error ? 'true' : undefined}>
            {done ? <span>{`${printed.head}${'•'.repeat(12)}${printed.tail}`}</span> : (
              <input
                ref={inputRef}
                type="text"
                value={pasted}
                onChange={(e) => { setPasted(e.target.value); if (error) setError(null); }}
                readOnly={phase === 'saving'}
                placeholder={t('Paste your key')}
                aria-label={t('Paste your key')}
                aria-invalid={error ? true : undefined}
                aria-describedby="key-arrival-note"
                spellCheck={false}
                autoComplete="off"
              />
            )}
          </div>
          <button type="submit" className="key-card-go" disabled={phase !== 'ask' || !pasted.trim()} data-state={done ? 'done' : phase === 'saving' ? 'saving' : pasted.trim() ? 'ready' : 'idle'}>
            {phase === 'saving' && <Loader2 size={15} className="animate-spin" />}
            {done && <Check size={16} strokeWidth={2.5} />}
            {phase === 'saving' ? t('Activating…') : done ? t('Activated') : t('Activate')}
          </button>
        </form>
        <div className="key-card-foot">
          {error
            ? <span id="key-arrival-note" role="alert">{error}</span>
            : <span id="key-arrival-note">{done ? '' : t('Not there yet? Check Spam or Promotions.')}</span>}
          <button type="button" onClick={() => setOpen(false)}>{done || asked ? t('Close') : t("I haven't paid")}</button>
        </div>
      </div>
    </GenieModal>
  );
};
