// src/components/CheckoutHelpPrompt.tsx
//
// "Did the payment fail?" (2026-12-17): someone in Russia, Belarus or Ukraine
// opened a checkout, which Dodo refuses there, and came back to the launcher. Asks
// whether the payment failed and gives the support address. Who and when:
// src/lib/checkoutRegion.mjs.
//
// Mounted once, at the launcher's root: every buy button (Plans & Billing,
// Unlock Pro, the trial card, the quota banner) opens its checkout through the
// main process, which answers 'checkout-opened' whatever Usage statistics says,
// and the Plans card closes itself as its checkout opens.
//
// The purchase survey's shell and type (onboarding/PurchaseReasonToaster.tsx).
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { GenieModal } from './ui/GenieModal';
import { useResolvedTheme } from '../hooks/useResolvedTheme';
import { useLanguage } from '../i18n';
import { getOrchestrator } from '../lib/onboarding/orchestrator';
import {
  CHECKOUT_HELP_EMAIL, CHECKOUT_REGION_OVERRIDE_KEY, blockedCheckoutHere, checkoutHelpLang, checkoutHelpWords, createCheckoutReturn,
} from '../lib/checkoutRegion.mjs';
import type { BlockedCheckout } from '../lib/checkoutRegion.mjs';

const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif';
const INK_DARK = { strong: '#F2F2F4', body: 'rgba(255,255,255,0.66)', faint: 'rgba(255,255,255,0.48)', line: 'rgba(255,255,255,0.24)', lineOn: 'rgba(255,255,255,0.44)', fillOn: 'rgba(255,255,255,0.06)' };
const INK_LIGHT = { strong: '#0B1020', body: 'rgba(11,16,32,0.68)', faint: 'rgba(11,16,32,0.58)', line: 'rgba(11,16,32,0.22)', lineOn: 'rgba(11,16,32,0.46)', fillOn: 'rgba(11,16,32,0.04)' };
const SHADOW_LIGHT = '0 30px 70px -28px rgba(16,24,40,0.40)';
const SHADOW_DARK = '0 40px 90px -30px rgba(0,0,0,0.85)';
const EASE_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';

const SLOT = 'checkout_help';

/** The card on screen, if any (the orchestrator shows one at a time). */
function cardOnScreen(): string | null {
  const orch = getOrchestrator();
  return orch.getExternalCard() ?? orch.getSnapshot().activeToasterId ?? (orch.getUserState().trialEndedOpen ? 'trial_ended' : null);
}

export const CheckoutHelpPrompt: React.FC = () => {
  const [from, setFrom] = useState<BlockedCheckout | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const meetingRef = useRef(false);
  const copiedTimer = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<HTMLElement | null>(null);
  const { lang: uiLang } = useLanguage();
  const isLight = useResolvedTheme() === 'light';
  const INK = isLight ? INK_LIGHT : INK_DARK;

  useEffect(() => {
    const api = window.electronAPI;
    let live = true;
    void api?.getMeetingActive?.().then((on) => { if (live) meetingRef.current = !!on; }).catch(() => {});
    const offMeeting = api?.onMeetingStateChanged?.((s) => { meetingRef.current = !!s?.isActive; });
    // The card the checkout was opened from, if any: the trial card and the
    // first-run guide's plans step stay up behind it, so this goes over them.
    let soldFrom: string | null = null;
    const trip = createCheckoutReturn({
      askGeo: async () => (await api?.getCheckoutGeo?.()) ?? null,
      decide: blockedCheckoutHere,
      show: (where) => {
        if (!live) return;
        getOrchestrator().claimExternalCard(SLOT, { force: true });
        // The buy button still has the keyboard: Enter would open a second checkout.
        focusBefore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        focusBefore.current?.blur();
        setFrom(where);
        setOpen(true);
      },
      // Not over a meeting, nor over a card that came up since: kept for a later return to this window.
      canShow: () => {
        const card = cardOnScreen();
        return !meetingRef.current && (card === null || card === soldFrom);
      },
    });
    // The browser can take the focus before this is heard, so the blur may already have passed.
    const offOpened = api?.onCheckoutOpened?.(() => { soldFrom = cardOnScreen(); trip.opened(!document.hasFocus()); });
    const onBlur = () => trip.left();
    const onFocus = () => { void trip.returned(); };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      offMeeting?.();
      offOpened?.();
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      getOrchestrator().releaseExternalCard(SLOT);
    };
  }, []);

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

  if (!from) return null;

  const lang = checkoutHelpLang(uiLang, navigator.languages, from.country);
  const words = checkoutHelpWords(lang, from);
  const copy = async () => {
    try { await navigator.clipboard.writeText(CHECKOUT_HELP_EMAIL); } catch { return; } // The address stays selectable.
    setCopied(true);
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
  };
  // Paying works from where they are, so they are not asked on later purchases.
  const worked = () => {
    try { localStorage.setItem(CHECKOUT_REGION_OVERRIDE_KEY, 'off'); } catch { /* blocked storage: asked again next time */ }
    setOpen(false);
  };
  // No mail app to open: the address is copied instead, and the button beside it says so.
  const email = async () => {
    const res = await window.electronAPI?.openMailto?.({ to: CHECKOUT_HELP_EMAIL, subject: words.subject, body: '' }).catch(() => undefined);
    if (!res?.success) await copy();
  };
  const button = (label: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: '9px 14px', borderRadius: 9, border: `1px solid ${INK.line}`, background: 'transparent', outline: 'none',
        cursor: 'pointer', fontFamily: FONT, fontSize: 13, fontWeight: 500, letterSpacing: '-0.01em', color: INK.strong,
        whiteSpace: 'nowrap', transition: `border-color 200ms ${EASE_CSS}, background-color 200ms ${EASE_CSS}`,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = INK.lineOn; e.currentTarget.style.background = INK.fillOn; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = INK.line; e.currentTarget.style.background = 'transparent'; }}
    >
      {label}
    </button>
  );

  return (
    <GenieModal
      open={open}
      label="CheckoutHelpPrompt"
      // Over whatever opened the checkout: the trial and Plans cards (9999), and
      // the first-run guide's own card (GuideCard.tsx, 2147483001).
      zIndex={2147483100}
      onBackdropClick={() => setOpen(false)}
      onOpened={() => cardRef.current?.focus({ preventScroll: true })}
      onClosed={() => {
        setFrom(null);
        setCopied(false);
        getOrchestrator().releaseExternalCard(SLOT);
        focusBefore.current?.focus({ preventScroll: true });
      }}
      // The words change with the country and the language: no picture of an earlier one.
      keepPictures={false}
      backdropStyle={{ background: isLight ? 'rgba(10,10,18,0.30)' : 'rgba(0,0,0,0.80)' }}
      padding={16}
      wrapStyle={{ width: '460px', maxWidth: '100%' }}
      cardStyle={{
        background: isLight ? '#F7F8FC' : '#1C1C1E',
        boxShadow: isLight
          ? 'inset 0 0 0 1px rgba(11,16,32,0.10), inset 0 1px 0 rgba(255,255,255,0.80), ' + SHADOW_LIGHT
          : 'inset 0 0 0 1px rgba(255,255,255,0.08), inset 0 1px 0 rgba(255,255,255,0.06), ' + SHADOW_DARK,
        fontFamily: FONT,
        WebkitFontSmoothing: 'antialiased',
      } as React.CSSProperties}
      cardProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'checkout-help-title', 'aria-describedby': 'checkout-help-desc' }}
      shadow={isLight ? SHADOW_LIGHT : SHADOW_DARK}
      radius={20}
    >
      <div ref={cardRef} tabIndex={-1} lang={lang} data-checkout-help={from.country} data-sure={from.sure} style={{ position: 'relative', padding: '36px 36px 26px', outline: 'none' }}>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={words.close}
          style={{
            position: 'absolute', top: 12, right: 12, width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 0, cursor: 'pointer', outline: 'none', background: 'none', border: 0, borderRadius: 8, color: INK.faint,
            transition: `color 180ms ${EASE_CSS}`,
          }}
          onMouseEnter={(e) => { e.currentTarget.style.color = INK.strong; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = INK.faint; }}
        >
          <X size={14} strokeWidth={2} />
        </button>

        <h2 id="checkout-help-title" style={{ fontSize: 30, fontWeight: 300, letterSpacing: '-0.032em', lineHeight: 1.1, margin: '0 0 14px', color: INK.strong }}>
          {words.title}
        </h2>
        <p id="checkout-help-desc" style={{ fontSize: 13.5, lineHeight: 1.55, letterSpacing: '-0.008em', color: INK.body, margin: 0, textWrap: 'pretty' } as React.CSSProperties}>
          {words.body}
        </p>
        <p style={{ fontSize: 13.5, fontWeight: 500, letterSpacing: '-0.008em', color: INK.strong, margin: '12px 0 0', userSelect: 'text', cursor: 'text' }}>
          {CHECKOUT_HELP_EMAIL}
        </p>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 22 }}>
          {button(words.email, () => { void email(); })}
          {/* For webmail, and a PC with no mail app. */}
          {button(copied ? words.copied : words.copy, () => { void copy(); })}
        </div>
        <button
          type="button"
          onClick={worked}
          style={{
            marginTop: 10, background: 'none', border: 0, padding: '9px 0', outline: 'none', cursor: 'pointer',
            fontFamily: FONT, fontSize: 13, fontWeight: 500, letterSpacing: '-0.008em', color: INK.faint, transition: `color 200ms ${EASE_CSS}`,
          }}
          onMouseEnter={(e) => { e.currentTarget.style.color = INK.body; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = INK.faint; }}
        >
          {words.worked}
        </button>
      </div>
    </GenieModal>
  );
};
