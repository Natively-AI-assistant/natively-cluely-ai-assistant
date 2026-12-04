import { useEffect, type RefObject } from 'react';
import { cardNameOf, plansVisit } from '../../lib/funnel/plansVisit.mjs';

/**
 * Tells the Plans & Billing visit (plansVisit.mjs) which plan card a mouse or
 * pen is resting on, so plans_visit can say which cards held attention.
 *
 * One pointerover / pointerout pair on the Plans root, never mousemove or
 * pointermove: pointerover fires when the pointer enters an element, so moving
 * between children of one card finds the same card and changes nothing. Touch
 * never counts. The tracker applies the 0.6 s rest and the visible-and-in-front
 * rule; this only reports where the pointer is.
 */
export function usePlanAttention(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let current: string | null = null;

    const moveTo = (card: string | null) => {
      if (card === current) return;
      if (current) plansVisit.pointerOff(current);
      current = card;
      if (card) plansVisit.pointerOn(card);
    };
    const pointerType = (e: PointerEvent) => e.pointerType === 'mouse' || e.pointerType === 'pen';
    const onOver = (e: PointerEvent) => {
      if (!pointerType(e)) return;
      moveTo(e.target instanceof Element ? cardNameOf(e.target) : null);
    };
    const onOut = (e: PointerEvent) => {
      if (!pointerType(e)) return;
      // Into another element of the Plans root: its pointerover decides. Only
      // leaving the root altogether (or the window) ends the rest here.
      const to = e.relatedTarget;
      if (to instanceof Node && root.contains(to)) return;
      moveTo(null);
    };
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerout', onOut);
    // A new visit starting while the pointer has not moved: pick the rest up again.
    const offStart = plansVisit.onStart(() => { if (current) plansVisit.pointerOn(current); });
    return () => {
      root.removeEventListener('pointerover', onOver);
      root.removeEventListener('pointerout', onOut);
      offStart();
      moveTo(null);
    };
  }, [rootRef]);
}
