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

import { genieTrackSteps } from './genieMotion.mjs';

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

/** A run's effects, a sample or a band at a time; each step takes well under a millisecond. */
function* buildSteps(run: TrackRun, geom: TrackGeometry, rows: Rows): Generator<undefined, KeyframeEffect[], unknown> {
  const track = yield* genieTrackSteps(run.from, run.to, run.ease, run.durationMs, geom, rows);
  const timing: KeyframeEffectOptions = { duration: run.durationMs, fill: 'both' };
  const effect = <T,>(values: T[], key: (v: T, i: number) => Keyframe) =>
    new KeyframeEffect(null, values.map((v, i) => ({ ...key(v, i), offset: track.offsets[i] })), timing);
  const effects: KeyframeEffect[] = [];
  for (const frames of track.bands) { effects.push(effect(frames, m => ({ transform: m }))); yield; }
  effects.push(effect(track.layerOpacity, o => ({ opacity: String(o) })));
  effects.push(effect(track.shadowTransform, (tf, i) => ({ transform: tf, opacity: String(track.shadowOpacity[i]) })));
  return effects;
}

function build(run: TrackRun, geom: TrackGeometry, rows: Rows): KeyframeEffect[] {
  const steps = buildSteps(run, geom, rows);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

/** `to` stands for the ease: an open has one, a close the other. */
const keyOf = (run: TrackRun, geom: TrackGeometry, rows: Rows) =>
  [run.to, run.durationMs, geom.top, geom.bottom, geom.width, geom.slotY, rows.length].join();

function keep(key: string, effects: KeyframeEffect[]) {
  kept.delete(key); // to the end: least recently used first
  kept.set(key, effects);
  if (kept.size > KEPT_TRACKS) kept.delete(kept.keys().next().value!);
  keepAWhile();
}

/** The run's effects without a target: one per band, then the band layer's, then the shadow's. Copy them; never play them. */
export function genieEffects(run: TrackRun, geom: TrackGeometry, rows: Rows): KeyframeEffect[] {
  if (!whole(run)) return build(run, geom, rows);
  const key = keyOf(run, geom, rows);
  const effects = kept.get(key) ?? build(run, geom, rows);
  keep(key, effects);
  return effects;
}

/** The most one idle moment is used for. The browser offers up to 50 ms, and a click in it would wait. */
const SLICE_MS = 4;

/**
 * Works the runs out in idle time, so that the click that asks for one is
 * answered at once. A little at a time, between two frames: in one go a run held
 * the page up for 19 ms on an M4, longer than a frame, just when a card had landed
 * whose picture the page draws itself (the fireworks). Returns the way to call it off.
 */
export function readyEffects(runs: TrackRun[], geom: TrackGeometry, rows: Rows): () => void {
  function* all() {
    for (const run of runs) {
      const key = keyOf(run, geom, rows);
      if (whole(run) && !kept.has(key)) keep(key, yield* buildSteps(run, geom, rows));
    }
  }
  const steps = all();
  let idle = 0;
  const work = (deadline: IdleDeadline) => {
    const began = performance.now();
    do { if (steps.next().done) return; } while (performance.now() - began < SLICE_MS && deadline.timeRemaining() > 1);
    idle = requestIdleCallback(work);
  };
  idle = requestIdleCallback(work);
  return () => cancelIdleCallback(idle);
}

/** One target moved by a copy of a kept effect. */
export function playEffect(effect: KeyframeEffect, target: Element): Animation {
  const own = new KeyframeEffect(effect);
  own.target = target;
  const animation = new Animation(own, document.timeline);
  animation.play();
  return animation;
}
