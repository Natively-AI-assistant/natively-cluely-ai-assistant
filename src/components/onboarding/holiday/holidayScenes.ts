// The holiday sale card's two moving pictures, drawn on a canvas over the
// artwork (HolidayScene.tsx): fireworks over the lake for New Year, and for
// Christmas the gold dust behind Santa's sleigh with snow over everything.
//
// Every frame is a function of the clock alone (seconds), with seeded random
// numbers, so a moment always looks the same: the card opens on a chosen moment,
// a still can be drawn for reduced motion, and a test can draw any of them.
//
// Drawn in the artwork's own space, 232 × 458 CSS px. No platform input.

export const SCENE_W = 232;
export const SCENE_H = 458;

type Ctx = CanvasRenderingContext2D;
type Rgb = readonly [number, number, number];

const TAU = Math.PI * 2;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const rgba = (c: Rgb, o: number) => `rgba(${c[0]},${c[1]},${c[2]},${o})`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
];

/** mulberry32: small, fast, the same everywhere. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function glow(x: Ctx, px: number, py: number, r: number, c: Rgb, o: number): void {
  const g = x.createRadialGradient(px, py, 0, px, py, r);
  g.addColorStop(0, rgba(c, o));
  g.addColorStop(1, rgba(c, 0));
  x.fillStyle = g;
  x.fillRect(px - r, py - r, 2 * r, 2 * r);
}

// ─── New Year ─────────────────────────────────────────────────────

/** Each shell's colour as it bursts, and as it dies. */
type Hue = readonly [Rgb, Rgb];
const GOLD: Hue = [[255, 206, 110], [230, 120, 40]];
const ROSE: Hue = [[255, 118, 142], [232, 62, 104]];
const PERI: Hue = [[160, 170, 255], [122, 118, 255]];
const WHITE: Hue = [[255, 236, 200], [226, 160, 84]];
const MINT: Hue = [[150, 240, 214], [46, 150, 140]];
const HOT: Rgb = [255, 252, 240];
const EMBER: Rgb = [255, 250, 235];

/** The waterline, the length of the show before it repeats, and a rocket's climb. */
const SHORE = 352;
const SHOW_S = 11;
const RISE_S = 0.95;

// launch time, burst x, y, radius, colour, sparks, willow (long falling trails)
const PROGRAMME: ReadonlyArray<readonly [number, number, number, number, Hue, number, boolean]> = [
  [0, 104, 112, 106, GOLD, 170, false],
  [0.9, 184, 196, 60, ROSE, 100, false],
  [1.6, 44, 208, 58, PERI, 96, false],
  [2.7, 146, 100, 100, WHITE, 130, true],
  [3.7, 60, 146, 82, ROSE, 130, false],
  [4.6, 184, 158, 72, PERI, 120, false],
  [5.5, 108, 106, 110, GOLD, 176, false],
  [6.2, 42, 224, 46, MINT, 78, false],
  [6.9, 188, 208, 54, ROSE, 90, false],
  [7.8, 80, 128, 92, PERI, 144, false],
  [8.7, 172, 110, 84, GOLD, 120, true],
  [9.6, 46, 196, 60, WHITE, 100, false],
];

interface Spark { dx: number; dy: number; phase: number; rate: number }
interface Shell { t: number; x: number; y: number; r: number; hue: Hue; willow: boolean; from: number; life: number; sparks: Spark[] }

const SHELLS: Shell[] = PROGRAMME.map(([t, x, y, r, hue, count, willow], i) => {
  const rand = rng(77 + i * 13);
  const sparks: Spark[] = [];
  for (let k = 0; k < count; k++) {
    // An even spread over a sphere, seen from the front; every fourth spark is an inner one.
    const z = 2 * rand() - 1;
    const a = rand() * TAU;
    const q = Math.sqrt(1 - z * z);
    const reach = k % 4 === 3 ? 0.34 + 0.34 * rand() : 0.92 + 0.12 * rand();
    sparks.push({ dx: Math.cos(a) * q * reach, dy: Math.sin(a) * q * reach, phase: rand() * TAU, rate: 0.85 + 0.3 * rand() });
  }
  return { t, x, y, r, hue, willow, sparks, from: x + (rand() - 0.5) * 46, life: willow ? 3.6 : 2.9 };
});

interface Ripple { dx: number; y: number; rx: number; ry: number; phase: number; power: number }

const RIPPLES: Ripple[] = (() => {
  const rand = rng(5);
  return Array.from({ length: 64 }, () => {
    const d = Math.pow(rand(), 1.4);
    return {
      dx: (rand() + rand() + rand() - 1.5) * (22 + 58 * d),
      y: SHORE + 3 + d * 100,
      rx: (3 + 7 * rand()) * (1 + 1.6 * d),
      ry: 0.35 + 0.55 * d,
      phase: rand() * TAU,
      power: 1 - 0.55 * d,
    };
  });
})();

/** The rocket, slowing as it climbs. */
function drawRocket(x: Ctx, s: Shell, age: number): void {
  const at = (q: number): [number, number] => {
    const u = Math.max(0, q) / RISE_S;
    const e = 1 - (1 - u) * (1 - u);
    return [s.from + (s.x - s.from) * e + Math.sin(q * 16) * 0.5, SHORE + (s.y - SHORE) * e];
  };
  x.strokeStyle = rgba(WHITE[0], 1);
  for (let k = 0; k < 7; k++) {
    const a = at(age - k * 0.045);
    const b = at(age - (k + 1) * 0.045);
    x.globalAlpha = 0.75 * (1 - k / 7) * (1 - (0.55 * age) / RISE_S);
    x.lineWidth = 1.3 - k * 0.13;
    x.beginPath();
    x.moveTo(a[0], a[1]);
    x.lineTo(b[0], b[1]);
    x.stroke();
  }
  x.globalAlpha = 1;
  const head = at(age);
  glow(x, head[0], head[1], 4, WHITE[0], 0.8);
}

function drawBurst(x: Ctx, s: Shell, a: number, t: number): void {
  const [bright, dying] = s.hue;
  // Sparks slow down in the air (drag) and sink (gravity).
  const drag = s.willow ? 1.5 : 1.9;
  const gravity = s.willow ? 30 : 15;
  const spread = (q: number) => 1 - Math.exp(-drag * q);
  const fall = (q: number) => gravity * (q - (1 - Math.exp(-drag * q)) / drag);
  const f = a / s.life;
  const fade = a < 0.16 ? 0.25 + a * 4.6 : f < 0.5 ? 1 : Math.pow(1 - (f - 0.5) / 0.5, 1.3);

  // The flash, and the colour it throws on the sky.
  x.globalAlpha = 1;
  glow(x, s.x, s.y, s.r * 1.5, bright, 0.26 * Math.exp(-2.1 * a));
  if (a < 0.3) glow(x, s.x, s.y, s.r * 0.5, EMBER, 0.5 * (1 - a / 0.3));

  // Trails: six pieces each, thinner and fainter towards the tail.
  const hot = Math.min(1, a / 0.35);
  const col = hot < 1 ? mix(HOT, bright, hot) : mix(bright, dying, Math.max(0, f - 0.35) / 0.65);
  const tail = s.willow ? 0.95 : 0.56;
  const pieces = 6;
  x.strokeStyle = rgba(col, 1);
  for (let j = 0; j < pieces; j++) {
    const q0 = Math.max(0, a - (tail * j) / pieces);
    const q1 = Math.max(0, a - (tail * (j + 1)) / pieces);
    if (q0 === q1) break;
    const r0 = s.r * spread(q0), r1 = s.r * spread(q1), g0 = fall(q0), g1 = fall(q1);
    x.lineWidth = 1.15 * (1 - 0.12 * j) * (1 - 0.3 * f);
    x.globalAlpha = fade * 0.95 * Math.pow(1 - j / pieces, 1.2);
    x.beginPath();
    for (const p of s.sparks) {
      x.moveTo(s.x + p.dx * r0, s.y + p.dy * r0 + g0);
      x.lineTo(s.x + p.dx * r1, s.y + p.dy * r1 + g1);
    }
    x.stroke();
  }

  // The embers, crackling as they die.
  const r = s.r * spread(a);
  const sink = fall(a);
  const size = 1.02 * (1 - 0.35 * f);
  x.fillStyle = rgba(mix(col, EMBER, 0.42), 1);
  for (const p of s.sparks) {
    const crackle = f > 0.4 ? 0.35 + 0.65 * Math.abs(Math.sin(a * 17 * p.rate + p.phase)) : 1;
    x.globalAlpha = Math.min(1, fade * 1.15) * crackle;
    x.beginPath();
    x.arc(s.x + p.dx * r, s.y + p.dy * r + sink, size, 0, TAU);
    x.fill();
  }

  // Its light on the water.
  const light = Math.min(1, a / 0.08) * Math.exp(-0.95 * a) * (s.r / 100);
  x.globalAlpha = 1;
  x.save();
  x.beginPath();
  x.rect(0, SHORE, SCENE_W, SCENE_H - SHORE);
  x.clip();
  x.translate(s.x, SHORE);
  x.scale(0.62, 1);
  glow(x, 0, 0, 104, bright, 0.42 * light);
  x.restore();
  x.fillStyle = rgba(mix(bright, [255, 255, 255], 0.3), 1);
  for (const w of RIPPLES) {
    x.globalAlpha = Math.min(1, light * 1.25) * w.power * (0.45 + 0.55 * Math.sin(t * 2.6 + w.phase)) ** 2;
    x.beginPath();
    x.ellipse(s.x + w.dx, w.y, w.rx, w.ry, 0, 0, TAU);
    x.fill();
  }
}

export function drawFireworks(x: Ctx, t: number): void {
  x.clearRect(0, 0, SCENE_W, SCENE_H);
  x.globalCompositeOperation = 'lighter';
  x.lineCap = 'round';
  for (const s of SHELLS) {
    const age = mod(t - s.t, SHOW_S);
    if (age < RISE_S) drawRocket(x, s, age);
    else if (age - RISE_S <= s.life) drawBurst(x, s, age - RISE_S, t);
  }
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';
}

// ─── Christmas ────────────────────────────────────────────────────

/** One round: Santa crosses the moon, then passes again far away, then the sky is empty. */
const NIGHT_S = 15;
/** The near team is drawn 159 px wide from a 212-unit picture. */
const TEAM_SCALE = 0.75;

export interface TeamAt { x: number; y: number; angle: number; on: boolean }

/** The near sleigh: left to right, climbing, with a gentle gallop. */
export function nearTeam(t: number): TeamAt {
  const u = mod(t, NIGHT_S) / 8.6;
  const v = Math.min(u, 1.2);
  const y = (q: number) => 112 - 58 * q + 6 * Math.sin(q * 11);
  return { x: -172 + 424 * v, y: y(v), angle: Math.atan2(y(v + 0.01) - y(v - 0.01), 8.48) * 0.8, on: u < 1.02 };
}

/** The far one: small and dark, right to left, high up. */
export function farTeam(t: number): TeamAt {
  const u = (mod(t, NIGHT_S) - 9.2) / 5;
  const v = Math.max(-0.1, Math.min(1.1, u));
  return { x: 252 - 320 * v, y: 84 - 34 * v + 2 * Math.sin(v * 16), angle: 0, on: u > -0.02 && u < 1.02 };
}

interface Flake { x: number; y: number; r: number; speed: number; alpha: number; phase: number; sway: number }

// Three depths: far and fine, the middle, and a few large ones close by.
const FLAKES: Flake[] = (() => {
  const rand = rng(41);
  return Array.from({ length: 74 }, (_, i) => {
    const d = i < 42 ? 0 : i < 66 ? 1 : 2;
    return {
      x: rand() * SCENE_W,
      y: rand() * 470,
      r: [0.45, 0.85, 1.7][d] + rand() * [0.4, 0.55, 0.8][d],
      speed: [9, 15, 25][d] * (0.85 + 0.3 * rand()),
      alpha: Math.min(1, [0.42, 0.7, 0.5][d] * (0.7 + 0.5 * rand())),
      phase: rand() * TAU,
      sway: 3 + 5 * rand(),
    };
  });
})();

const DUST_EVERY_S = 0.011;
const DUST_LIFE_S = 2.4;

export function drawChristmas(x: Ctx, t: number): void {
  x.clearRect(0, 0, SCENE_W, SCENE_H);

  // Gold dust: each grain left where the sleigh was, drifting down as it goes out.
  x.globalCompositeOperation = 'lighter';
  for (let i = Math.floor((t - DUST_LIFE_S) / DUST_EVERY_S); i <= t / DUST_EVERY_S; i++) {
    const born = i * DUST_EVERY_S;
    const age = t - born;
    const sleigh = nearTeam(born);
    if (age < 0 || !sleigh.on) continue;
    const rand = rng(i * 7919 + 13);
    const f = age / DUST_LIFE_S;
    const px = sleigh.x + (4 + 60 * rand()) * TEAM_SCALE - age * (6 + 10 * rand());
    const py = sleigh.y + (58 + 9 * rand()) * TEAM_SCALE + age * age * 4 + age * (rand() - 0.45) * 13;
    const tint = rand();
    x.globalAlpha = Math.min(1, Math.pow(Math.max(0, 1 - f), 1.5) * (0.4 + 0.65 * Math.abs(Math.sin(age * 9 + rand() * 6))));
    x.fillStyle = tint < 0.6 ? '#ffd57a' : tint < 0.85 ? '#fff3cf' : '#ffb765';
    x.beginPath();
    x.arc(px, py, 0.35 + 0.95 * rand() * rand(), 0, TAU);
    x.fill();
  }

  x.globalCompositeOperation = 'source-over';
  x.fillStyle = '#fff';
  for (const s of FLAKES) {
    x.globalAlpha = s.alpha;
    x.beginPath();
    x.arc(s.x + Math.sin(t * 0.55 + s.phase) * s.sway, mod(s.y + s.speed * t, 470) - 6, s.r, 0, TAU);
    x.fill();
  }
  x.globalAlpha = 1;
}

/**
 * Where each picture starts, and the still drawn for reduced motion: the card
 * opens as the first gold shell is climbing, or as the reindeer come into view.
 */
export const SCENE_MOMENTS = {
  christmas: { open: 1.4, still: 4.6 },
  newyear: { open: 0.6, still: 5.4 },
} as const;
