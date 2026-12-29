// The first start on a Mac draws every effect of the app once, in a small picture under the
// resting logo, before the first screen (effectPalette.ts says why). Windows keeps nothing
// that is built from one start to the next, and builds it in short pieces: nothing to gain.

import type { DrawnBefore } from './drawnBefore';
import type { drawPalette, Pictures } from './effectPalette';

/** How drawnHere knows it. */
export const PALETTE_DRAWN = 'every effect';
/** Cut short once. A second time it is left at that: a Mac without graphics acceleration never gets to the end of it. */
export const PALETTE_TRIED = 'every effect, cut short';

interface Options {
  mac: boolean;
  drawn: DrawnBefore;
  /** The screen that is drawn after it: unseen until then, so that nothing of it is drawn in between. */
  layer: HTMLElement | null;
  pictures: Pictures;
  /** Read only when it is needed: once per computer. */
  load: () => Promise<{ drawPalette: typeof drawPalette }>;
  wait?: Parameters<typeof drawPalette>[2];
}

/** Calls `drawScreen`, which returns a cancel, after the palette or at once. Returns a cancel for whatever is going on. */
export function paletteFirst(drawScreen: () => () => void, { mac, drawn, layer, pictures, load, wait }: Options): () => void {
  if (!mac || !layer || drawn.has(PALETTE_DRAWN)) return drawScreen();
  layer.style.opacity = '0';
  let off = false, cancel = () => {};
  const next = () => { if (off) return; layer.style.opacity = ''; cancel = drawScreen(); };
  load().then(({ drawPalette: draw }) => {
    if (off) return;
    cancel = draw(pictures, (whole) => { drawn.add(PALETTE_DRAWN, whole || drawn.has(PALETTE_TRIED)); if (!whole) drawn.add(PALETTE_TRIED, true); next(); }, { under: layer.parentElement ?? undefined, ...wait });
  }).catch(next);
  return () => { off = true; layer.style.opacity = ''; cancel(); };
}
