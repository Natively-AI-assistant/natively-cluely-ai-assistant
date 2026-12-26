// A card for someone who opened a checkout and came back to the launcher:
// when to show it, and what must not be covered by it. Two cards use it, the
// region question (CheckoutHelpPrompt) and "Your key is in your email"
// (KeyArrivalPrompt); their `decide`s never both say yes.
import { useCallback, useEffect, useRef } from 'react';
import { getOrchestrator } from '../lib/onboarding/orchestrator';
import { createCheckoutReturn } from '../lib/checkoutRegion.mjs';
import type { OpenedCheckout } from '../types/openedCheckout';

type Geo = { country: string | null; noCheckout: string[] | null };

/** The card on screen, if any (the orchestrator shows one at a time). */
function cardOnScreen(): string | null {
  const orch = getOrchestrator();
  return orch.getExternalCard() ?? orch.getSnapshot().activeToasterId ?? (orch.getUserState().trialEndedOpen ? 'trial_ended' : null);
}

// Both cards ask where the computer is at the same moment: one request, one
// answer, so they cannot disagree.
let asked: { at: number; answer: Promise<Geo | null> } | null = null;
function askGeo(): Promise<Geo | null> {
  if (!asked || Date.now() - asked.at > 1000) {
    asked = { at: Date.now(), answer: (window.electronAPI?.getCheckoutGeo?.() ?? Promise.resolve(null)).catch(() => null) };
  }
  return asked.answer;
}

export function useCheckoutReturn<S>({ slot, opened, decide, show, minAwayMs }: {
  /** The card's name in the orchestrator's one-card-at-a-time slot. */
  slot: string;
  /** A checkout just opened in the browser. */
  opened?: () => void;
  /** They are back: what to show for this checkout, or null for nothing. */
  decide: (geo: Geo | null, checkout: OpenedCheckout | null) => S | null | Promise<S | null>;
  show: (what: S) => void;
  minAwayMs?: number;
}): { closed: () => void; showNow: (what: S) => void } {
  const latest = useRef({ opened, decide, show });
  latest.current = { opened, decide, show };
  const focusBefore = useRef<HTMLElement | null>(null);

  /** The card, over what is on screen: at once when the user asks for it, or after a checkout. */
  const showNow = useCallback((what: S) => {
    getOrchestrator().claimExternalCard(slot, { force: true });
    // The button that led here still has the keyboard: Enter would press it again (a second checkout).
    focusBefore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusBefore.current?.blur();
    latest.current.show(what);
  }, [slot]);

  useEffect(() => {
    const api = window.electronAPI;
    let live = true;
    let meeting = false;
    void api?.getMeetingActive?.().then((on) => { if (live) meeting = !!on; }).catch(() => {});
    const offMeeting = api?.onMeetingStateChanged?.((s) => { meeting = !!s?.isActive; });
    // The card the checkout was opened from, if any: the trial card and the
    // first-run guide's plans step stay up behind it, so this goes over them.
    let soldFrom: string | null = null;
    let checkout: OpenedCheckout | null = null;
    const t = createCheckoutReturn<Geo, S>({
      askGeo,
      decide: (geo) => latest.current.decide(geo, checkout),
      show: (what) => { if (live) showNow(what); },
      // Not over a meeting, nor over a card that came up since: kept for a later return to this window.
      canShow: () => {
        const card = cardOnScreen();
        return !meeting && (card === null || card === soldFrom);
      },
      minAwayMs,
    });
    // The browser can take the focus before this is heard, so the blur may already have passed.
    const offOpened = api?.onCheckoutOpened?.((info) => {
      checkout = info ?? null;
      latest.current.opened?.();
      soldFrom = cardOnScreen();
      t.opened(!document.hasFocus());
    });
    const onBlur = () => t.left();
    const onFocus = () => { void t.returned(); };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      offMeeting?.();
      offOpened?.();
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      getOrchestrator().releaseExternalCard(slot);
    };
  }, [slot, minAwayMs, showNow]);

  /** The card is gone: the slot is free, and the keyboard goes back to where it was. */
  const closed = useCallback(() => {
    getOrchestrator().releaseExternalCard(slot);
    focusBefore.current?.focus({ preventScroll: true });
  }, [slot]);
  return { closed, showNow };
}
