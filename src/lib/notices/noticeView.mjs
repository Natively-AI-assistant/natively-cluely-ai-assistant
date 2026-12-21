// src/lib/notices/noticeView.mjs
//
// What the server notice card (src/components/notices/) decides before it
// draws: whether a RendererNotice may be drawn at all, the countdown text,
// where a button goes, and colour arithmetic on the validated palette. Pure,
// no DOM, no platform branches, so all of it is executed in tests
// (__tests__/noticeView.test.mjs); the card only renders what this returns.

import { validatePayload, SETTINGS_TAB_IDS } from './noticeSchema.mjs';

// Pictures main hands over (NoticeService.current): base64 data: URLs of the
// three raster types it downloads. Nothing else is ever put in an <img>.
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * Re-validate a RendererNotice in the renderer and check it carries every
 * picture it uses. Never throws.
 *
 * @param {unknown} notice
 * @returns {{ ok: true, payload: import('./noticeSchema.mjs').NoticePayload, images: Record<string,string> } | { ok: false, error: string }}
 */
export function prepareNotice(notice) {
  try {
    if (!notice || typeof notice !== 'object') return { ok: false, error: 'invalid:notice' };
    const { campaignId, payload, images } = /** @type {any} */ (notice);
    const v = validatePayload(payload);
    if (!v.ok) return { ok: false, error: v.error };
    if (campaignId !== v.payload.campaign_id) return { ok: false, error: 'campaign_mismatch' };
    const given = images && typeof images === 'object' ? images : {};
    const used = [];
    const panel = v.payload.message.side_panel;
    if (panel && panel.kind === 'image') used.push(panel.image_id);
    for (const b of v.payload.message.blocks) if (b.type === 'image') used.push(b.image_id);
    const out = {};
    for (const id of used) {
      const url = Object.hasOwn(given, id) ? given[id] : undefined;
      if (typeof url !== 'string' || !DATA_IMAGE_RE.test(url)) return { ok: false, error: `image_missing:${id}` };
      out[id] = url;
    }
    return { ok: true, payload: v.payload, images: out };
  } catch {
    return { ok: false, error: 'invalid:notice' };
  }
}

// ─── Countdown ────────────────────────────────────────────────────

/** Milliseconds until `to` (ISO), never below zero. */
export function countdownMsLeft(to, now) {
  const end = Date.parse(to);
  if (!Number.isFinite(end) || !Number.isFinite(now)) return 0;
  return Math.max(0, end - now);
}

/** "2d 4h 13m", "4h 5m", and in the last hour "12m 30s". */
export function formatCountdown(ms) {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

// ─── Buttons ──────────────────────────────────────────────────────

/**
 * Where a button goes. The schema already refused anything else; this checks
 * again so a route is never built from an unchecked string.
 *
 * @returns {{ kind: 'url', url: string } | { kind: 'settings', tab: string } | { kind: 'update' } | null}
 */
export function noticeActionRoute(action) {
  if (!action || typeof action !== 'object') return null;
  if (action.type === 'open_url') {
    if (typeof action.url !== 'string') return null;
    try {
      const u = new URL(action.url);
      if (u.protocol !== 'https:' || u.href !== action.url) return null;
    } catch {
      return null;
    }
    return { kind: 'url', url: action.url };
  }
  if (action.type === 'open_app') {
    const t = action.target;
    if (t === 'plans') return { kind: 'settings', tab: 'plans' };
    if (t === 'update') return { kind: 'update' };
    if (typeof t === 'string' && t.startsWith('settings:') && SETTINGS_TAB_IDS.includes(t.slice(9))) {
      return { kind: 'settings', tab: t.slice(9) };
    }
  }
  return null;
}

// ─── Colours ──────────────────────────────────────────────────────
// Only the two forms the schema lets through: #RRGGBB(AA) and rgba(r,g,b,a).

const HEX_RE = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i;
const RGBA_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/;

/** @returns {{ r: number, g: number, b: number, a: number } | null} */
export function parseColor(c) {
  if (typeof c !== 'string') return null;
  const h = HEX_RE.exec(c);
  if (h) {
    return {
      r: parseInt(h[1], 16), g: parseInt(h[2], 16), b: parseInt(h[3], 16),
      a: h[4] === undefined ? 1 : parseInt(h[4], 16) / 255,
    };
  }
  const m = RGBA_RE.exec(c);
  if (m) {
    const [r, g, b, a] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (r > 255 || g > 255 || b > 255 || a > 1) return null;
    return { r, g, b, a };
  }
  return null;
}

/** The colour with its alpha multiplied by `alpha`; the colour itself when it cannot be read. */
export function withAlpha(c, alpha) {
  const p = parseColor(c);
  if (!p) return c;
  const a = Math.round(p.a * alpha * 1000) / 1000;
  return `rgba(${p.r},${p.g},${p.b},${a})`;
}

const INK_DARK = '#0B1020';
const INK_LIGHT = '#FFFFFF';

function luminance({ r, g, b }) {
  const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The fill of a `color` side panel in the resolved theme: `color_dark` in the
 * dark theme when the payload gives one, else `color`. null for any other panel.
 * @param {unknown} panel validated side_panel
 * @param {'light' | 'dark'} theme
 * @returns {string | null}
 */
export function panelColor(panel, theme) {
  const p = /** @type {any} */ (panel);
  if (!p || p.kind !== 'color' || typeof p.color !== 'string') return null;
  return theme === 'dark' && typeof p.color_dark === 'string' ? p.color_dark : p.color;
}

/** Text colour for a label on a `fill`: whichever of dark and white contrasts more. */
export function inkOn(fill) {
  const p = parseColor(fill);
  if (!p) return INK_LIGHT;
  const L = luminance(p);
  const vsWhite = 1.05 / (L + 0.05);
  const vsDark = (L + 0.05) / (luminance(parseColor(INK_DARK)) + 0.05);
  return vsDark > vsWhite ? INK_DARK : INK_LIGHT;
}

// ─── Spacing ──────────────────────────────────────────────────────

/** Gap between blocks (px) for the style's spacing. */
export const SPACING_GAP = Object.freeze({ compact: 8, normal: 12, roomy: 18 });

export function spacingGap(spacing) {
  return Object.hasOwn(SPACING_GAP, spacing) ? SPACING_GAP[spacing] : SPACING_GAP.normal;
}

// ─── Identity ─────────────────────────────────────────────────────

/**
 * What App compares before writing a freshly read notice into state: the
 * campaign, its signed version (an edited message keeps its campaign id but
 * gets a new version, and must replace the old copy) and the set of pictures it
 * carries. The same notice read again on focus has the same identity, so
 * nothing re-renders.
 */
export function noticeIdentity(notice) {
  if (!notice || typeof notice !== 'object') return 'none';
  const images = notice.images && typeof notice.images === 'object' ? Object.keys(notice.images).sort() : [];
  const version = typeof notice.version === 'string' ? notice.version : '';
  return JSON.stringify([String(notice.campaignId), version, images]);
}
