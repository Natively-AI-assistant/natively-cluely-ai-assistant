// The genie's compositor tracks, worked out once and kept (2026-12-28).
//
// A pour is one Web Animation per band with a keyframe every 8 ms: some 80
// bands and 79 keyframes for Settings, 6,300 matrices. Working them out and
// having the browser parse them took about 35 ms of the main thread on every
// open and every close, right after the click, and always with the same result
// for a card of the same size in the same window. A KeyframeEffect keeps its
// keyframes parsed, and a copy of one costs next to nothing (48 bands: 12.3 ms
// to animate(), 1.0 ms to copy), so the first run of a card's open and close
// is kept and later ones are copies of it. Kept for as long as a card is up and
// a minute after: the browser holds about 20 MB for the pair.

import { genieTrack } from './genieMotion.mjs';

export interface TrackGeometry { top: number; bottom: number; width: number; slotY: number }
export type Rows = [number, number][];
export interface TrackRun { from: number; to: number; durationMs: number; ease: (t: number) => number }

/** Open and close of two card sizes: Settings, and Modes / Profile Intelligence. */
export const KEPT_TRACKS = 4;
export const KEEP_MS = 60_000;
const kept = new Map<string, KeyframeEffect[]>();
let cardsUp = 0;
let letGo: ReturnType<typeof setTimeout> | undefined;

function keepAWhile() {
  clearTimeout(letGo);
  if (cardsUp === 0) letGo = setTimeout(() => kept.clear(), KEEP_MS);
}

/** Keeps the tracks for as long as a card is up, so that its close is ready however late it comes. Returns the way to end it. */
export function holdTracks(): () => void {
  cardsUp++;
  clearTimeout(letGo);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    cardsUp--;
    keepAWhile();
  };
}

/** From rest to rest. A close taking over mid-open starts anywhere, and is not worth keeping. */
const whole = (run: TrackRun) => (run.from === 1 && run.to === 0) || (run.from === 0 && run.to === 1);

function build(run: TrackRun, geom: TrackGeometry, rows: Rows): KeyframeEffect[] {
  const track = genieTrack(run.from, run.to, run.ease, run.durationMs, geom, rows);
  const timing: KeyframeEffectOptions = { duration: run.durationMs, fill: 'both' };
  const effect = <T,>(values: T[], key: (v: T, i: number) => Keyframe) =>
    new KeyframeEffect(null, values.map((v, i) => ({ ...key(v, i), offset: track.offsets[i] })), timing);
  return [
    ...track.bands.map(frames => effect(frames, m => ({ transform: m }))),
    effect(track.layerOpacity, o => ({ opacity: String(o) })),
    effect(track.shadowTransform, (tf, i) => ({ transform: tf, opacity: String(track.shadowOpacity[i]) })),
  ];
}

/** The run's effects without a target: one per band, then the band layer's, then the shadow's. Copy them; never play them. */
export function genieEffects(run: TrackRun, geom: TrackGeometry, rows: Rows): KeyframeEffect[] {
  if (!whole(run)) return build(run, geom, rows);
  // `to` stands for the ease: an open has one, a close the other.
  const key = [run.to, run.durationMs, geom.top, geom.bottom, geom.width, geom.slotY, rows.length].join();
  const effects = kept.get(key) ?? build(run, geom, rows);
  kept.delete(key); // to the end: least recently used first
  kept.set(key, effects);
  if (kept.size > KEPT_TRACKS) kept.delete(kept.keys().next().value!);
  keepAWhile();
  return effects;
}

/** One target moved by a copy of a kept effect. */
export function playEffect(effect: KeyframeEffect, target: Element): Animation {
  const own = new KeyframeEffect(effect);
  own.target = target;
  const animation = new Animation(own, document.timeline);
  animation.play();
  return animation;
}
