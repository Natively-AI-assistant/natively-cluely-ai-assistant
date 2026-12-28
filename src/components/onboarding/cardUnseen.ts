// src/components/onboarding/cardUnseen.ts
//
// The first open of a card, before anybody sees it. What it is drawn with depends on
// how it is drawn: pinched and clipped it takes other programs than at rest, and
// faint others than at full strength. So the card, or the strips its picture is cut
// into, goes through the poses of an open, one a frame:
//
//   - at full strength behind a hole one pixel wide. Drawn straight into the window,
//     inside its round corners.
//   - all of it, too faint to see (a quarter of one step out of 255). Put together in a
//     picture of its own first, with what it leaves half uncovered behind it.
//   - strips: the pour itself, all but standing still on its first frame, on which
//     nothing shows yet.
//
// While programs are being built the browser leaves out poses, so a round is repeated
// until all of it has come at an even pace. The page runs a few frames ahead of the
// graphics process: that many more have to be even before a round counts.
import { CALM_FRAME_MS } from '../../lib/whenDrawn';
import { genieBands, genieEdges, genieFrame, type GenieGeometry } from './genieMotion.mjs';

export const UNSEEN = '0.001';
const PEEPHOLE = 'inset(50% calc(50% - 0.5px) calc(50% - 0.5px) 50%)';
const AHEAD_FRAMES = 3;
/** How far poured, in each round. */
export const OUTLINE_ROUNDS = [[0.3, 0.05, 0], [0.9, 0.75, 0.6, 0.45, 0.3, 0.15, 0.05, 0]];
/** Strips are bent or they are not. The last round is the held pour. */
export const STRIP_ROUNDS = [[0.3, 0], [0.75, 0.6, 0.45], [1]];

/**
 * The shadow at rest, too faint to see. It is drawn once, at the size it has when
 * it is put up, and only moved after that: put up folded into the slot it was
 * drawn squashed, by other programs than for a close, and blurred when it opened.
 */
export function putUpShadow(shadow: HTMLElement): void {
  shadow.style.display = 'block';
  shadow.style.transform = 'none';
  shadow.style.opacity = UNSEEN;
}

interface UnseenCard {
  card: HTMLElement;
  /** What holds the card and is never moved. */
  wrap: HTMLElement | null;
  /** The strips' layer, and which rows of the card each strip shows. Null: the card itself is bent. */
  layer: HTMLElement | null;
  rows: [number, number][] | null;
  geom: GenieGeometry | null;
  /** Null: this card moves without one. */
  shadow: HTMLElement | null;
  /** Puts the strips' pour up, all but standing still on its first frame. */
  holdPour: () => void;
}

/** Starts the rounds. `shown`: all of it has been drawn. `back`: nothing is left of it on the card. */
export function drawUnseen({ card, wrap, layer, rows, geom, shadow, holdPour }: UnseenCard): { back: () => void; shown: () => boolean } {
  const strips = rows && layer && geom ? { rows, layer, geom } : null;
  const rounds = strips ? STRIP_ROUNDS : OUTLINE_ROUNDS;

  const begin = (round: number) => {
    const peep = round === 0;
    if (wrap) wrap.style.clipPath = peep ? PEEPHOLE : '';
    if (strips && round === STRIP_ROUNDS.length - 1) {
      strips.layer.style.opacity = strips.layer.style.transform = '';
      holdPour();
      return;
    }
    const strength = peep ? '1' : UNSEEN;
    if (strips) strips.layer.style.opacity = strength;
    else { card.style.visibility = ''; card.style.opacity = strength; }
    if (!shadow) return;
    // At rest, as a close starts with it; then squashed, as an open does: what of
    // it lies below the window at rest is drawn as well.
    if (peep) putUpShadow(shadow);
    shadow.style.opacity = strength;
    if (!peep) shadow.style.transform = 'scaleY(0.4)';
  };

  const pose = (p: number, peep: boolean) => {
    if (strips) {
      const { rows, layer, geom } = strips;
      genieBands(p, geom, rows).forEach((m, b) => { (layer.children[b] as HTMLElement).style.transform = m; });
      // A strip's slanting edge is smoothed, by a program of its own: one has to lie behind the hole.
      const { top, bottom } = genieEdges(p, geom), whole = geom.bottom - geom.top;
      const edges = rows.map(([r0]) => top - geom.top + (r0 / whole) * (bottom - top) - whole / 2);
      const nearest = edges.reduce((near, y) => (Math.abs(y) < Math.abs(near) ? y : near));
      layer.style.transform = peep ? `translateY(${(-nearest).toFixed(2)}px)` : '';
      return;
    }
    const f = geom && shadow && p > 0 ? genieFrame(p, geom) : { transform: '', clipPath: '' };
    card.style.transform = f.transform;
    card.style.clipPath = f.clipPath;
  };

  let round = 0, i = 0, even = 0, last = 0, frame = 0, done = false;
  const next = (now = 0) => {
    even = last && now - last <= CALM_FRAME_MS ? even + 1 : 0;
    last = now;
    if (even > rounds[round].length + AHEAD_FRAMES) {
      if (round < rounds.length - 1) { round++; i = even = 0; begin(round); }
      else done = true;
    }
    const poses = rounds[round];
    if (poses.length > 1) pose(poses[i++ % poses.length], round === 0);
    frame = requestAnimationFrame(next);
  };
  begin(0);
  next();

  return {
    shown: () => done,
    back: () => {
      cancelAnimationFrame(frame);
      if (wrap) wrap.style.clipPath = '';
      if (shadow) shadow.style.display = 'none';
      if (strips) strips.layer.style.opacity = strips.layer.style.transform = '';
      else card.style.transform = card.style.clipPath = card.style.opacity = '';
    },
  };
}
