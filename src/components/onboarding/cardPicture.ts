// src/components/onboarding/cardPicture.ts
//
// A picture of a card nobody has seen yet, so that its first open pours out like
// every later one. The kept pictures (genieSnapshots.ts) are photographs of the
// window, and a card has to have been on screen for that: its very first open, or
// the first in a new theme or size, had none and only its outline was bent.
//
// The page can draw one itself: a copy of the card laid out inside a <canvas> is
// not shown, and drawElementImage puts it into the canvas exactly as the page would
// show it (Chromium's CanvasDrawElement, switched on for the launcher window in
// electron/WindowHelper.ts). Where that is missing, or anything goes wrong, there
// is no picture and the card pours out as its outline, as before.
import { isLoading, type GenieSnapshot } from './genieSnapshots';

/** Its contents have come: nothing in it says it is loading, and nothing has changed for this long. */
export const CARD_QUIET_MS = 50;
/** A card that goes on loading is drawn as it is after this long. */
export const CARD_LOADS_MS = 250;
/** The page paints the copy with its next frame. With none coming (a covered window) there is no picture. */
export const PICTURE_CAP_MS = 1500;

type DrawnCanvas = HTMLCanvasElement & { onpaint?: (() => void) | null; requestPaint?: () => void };
type ElementContext = CanvasRenderingContext2D & { drawElementImage?: (el: Element, x: number, y: number) => unknown };

export const canDrawElements = (): boolean =>
  typeof CanvasRenderingContext2D !== 'undefined' && 'drawElementImage' in CanvasRenderingContext2D.prototype;

/**
 * Draws `card`, and calls `done` once: with the picture, or with null. `copyOf`
 * gives a still copy of the card, standing at the top left of what holds it; `laid`
 * is called with it once it is on the page. Returns a cancel; `done` is not called
 * after it.
 */
export function drawCardPicture(card: HTMLElement, holder: HTMLElement, { copyOf, laid, done }: {
  copyOf: () => HTMLElement;
  laid: (copy: HTMLElement) => void;
  done: (snap: GenieSnapshot | null) => void;
}): () => void {
  const asked = performance.now();
  let over = false, frame = 0, changedAt = asked;
  let canvas: DrawnCanvas | null = null;
  const changes = new MutationObserver(() => { changedAt = performance.now(); });
  const stop = () => { over = true; cancelAnimationFrame(frame); clearTimeout(cap); changes.disconnect(); canvas?.remove(); canvas = null; };
  const end = (snap: GenieSnapshot | null) => { if (over) { snap?.bitmap.close(); return; } stop(); done(snap); };

  const draw = (width: number, height: number) => {
    const ctx = canvas?.getContext('2d') as ElementContext | null;
    const copy = canvas?.firstElementChild;
    if (over || !canvas || !copy || !ctx?.drawElementImage) { end(null); return; }
    try {
      ctx.drawElementImage(copy, 0, 0);
      createImageBitmap(canvas).then((bitmap) => end({ bitmap, width, height, transient: true }), () => end(null));
    } catch { end(null); }
  };

  const lay = () => {
    // Of what holds it: the card itself is folded into its slot already.
    const { width, height } = holder.getBoundingClientRect();
    if (width < 8 || height < 8) { end(null); return; }
    try {
      canvas = document.createElement('canvas') as DrawnCanvas;
      canvas.setAttribute('layoutsubtree', '');
      canvas.width = Math.round(width * window.devicePixelRatio);
      canvas.height = Math.round(height * window.devicePixelRatio);
      canvas.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
      // What lies in a canvas can still be reached by keyboard and screen reader.
      canvas.setAttribute('inert', '');
      canvas.setAttribute('aria-hidden', 'true');
      const copy = copyOf();
      canvas.appendChild(copy);
      canvas.onpaint = () => { if (canvas) canvas.onpaint = null; draw(width, height); };
      holder.appendChild(canvas);
      laid(copy);
      canvas.requestPaint?.();
    } catch { end(null); }
  };

  const cap = setTimeout(() => end(null), canDrawElements() ? PICTURE_CAP_MS : 0);
  if (!canDrawElements()) return stop;
  changes.observe(card, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  const look = () => {
    const now = performance.now();
    if ((isLoading(card) || now - changedAt < CARD_QUIET_MS) && now - asked < CARD_LOADS_MS) { frame = requestAnimationFrame(look); return; }
    changes.disconnect();
    lay();
  };
  frame = requestAnimationFrame(look);
  return stop;
}
