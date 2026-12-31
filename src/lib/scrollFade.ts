/**
 * The fade at the edges of a scrolling area: how far its mask reaches in from
 * the top and the bottom, written to `<name>-top` and `<name>-bottom` (lengths
 * the area's CSS registers and uses in its mask-image).
 *
 * Not a scroll-driven animation, which needs no script: in Electron 43
 * (Chromium 150) the window's process crashes when an area with one appears
 * while the window has a caret or a selection and the mouse moves. The new
 * timeline starts after layout, which leaves styles to work out at the point
 * where painting the selection requires them done (Document::UpdateStyleAnd-
 * LayoutTreeForThisDocument under LayoutSelection::Commit). Same on macOS and
 * Windows. tests/overlay/scroll-fade-selection.check.mjs shows it.
 */

interface ScrollPosition { scrollTop: number; scrollHeight: number; clientHeight: number }

const within = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/** Each fade grows with the distance to its end; an area that does not scroll has none. */
export function scrollFadeLengths(at: ScrollPosition, top: number, bottom: number): { top: number; bottom: number } {
  const range = at.scrollHeight - at.clientHeight;
  if (range <= 0) return { top: 0, bottom: 0 };
  const below = range - at.scrollTop;
  // scrollTop has fractions, the heights are rounded: under a pixel is the end.
  return { top: within(at.scrollTop, top), bottom: below < 1 ? 0 : within(below, bottom) };
}

export interface ScrollFadeOptions {
  /** The longest fades, in px. */
  top: number;
  bottom: number;
  /** The custom properties' name without -top and -bottom, e.g. '--ov-fade'. */
  name: string;
}

/** Keeps the two lengths right as the area scrolls and its content changes. Returns how to stop. */
export function attachScrollFade(el: HTMLElement, { top, bottom, name }: ScrollFadeOptions): () => void {
  let shown = { top: 0, bottom: 0 };
  const update = () => {
    const next = scrollFadeLengths(el, top, bottom);
    if (next.top !== shown.top) el.style.setProperty(`${name}-top`, `${next.top}px`);
    if (next.bottom !== shown.bottom) el.style.setProperty(`${name}-bottom`, `${next.bottom}px`);
    shown = next;
  };
  update();
  el.addEventListener('scroll', update, { passive: true });
  // Content that grows or shrinks moves the ends without a scroll event. The
  // observer runs after layout, so reading the heights there costs nothing.
  const sizes = new ResizeObserver(update);
  sizes.observe(el);
  for (const child of Array.from(el.children)) sizes.observe(child);
  const rows = new MutationObserver((changes) => {
    for (const { addedNodes, removedNodes } of changes) {
      removedNodes.forEach((n) => { if (n instanceof Element) sizes.unobserve(n); });
      addedNodes.forEach((n) => { if (n instanceof Element) sizes.observe(n); });
    }
    update();
  });
  rows.observe(el, { childList: true });
  return () => {
    el.removeEventListener('scroll', update);
    sizes.disconnect();
    rows.disconnect();
    // The next attach takes both for 0px, which is what they are again.
    el.style.removeProperty(`${name}-top`);
    el.style.removeProperty(`${name}-bottom`);
  };
}

/** attachScrollFade as a ref: `const fadeList = scrollFadeRef({...})`, outside the component. */
export function scrollFadeRef(options: ScrollFadeOptions): (el: HTMLElement | null) => (() => void) | undefined {
  return (el) => (el ? attachScrollFade(el, options) : undefined);
}
