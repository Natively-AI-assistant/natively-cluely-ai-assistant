// src/lib/notices/noticeColor.mjs
//
// Colour arithmetic for notices, shared by the schema (palette readability)
// and the view (ink on a panel). Only the two forms the schema lets through:
// #RRGGBB(AA) and rgba(r,g,b,a). Pure, no platform input.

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

/** WCAG relative luminance of an opaque colour (0 black, 1 white). */
export function luminance({ r, g, b }) {
  const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** `fg` laid over the opaque `bg` (alpha composited), as an opaque colour. */
export function over(fg, bg) {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

/** WCAG contrast ratio of two opaque colours (1 to 21). */
export function contrast(x, y) {
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
