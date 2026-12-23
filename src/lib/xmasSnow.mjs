// Snow for the launcher's Christmas theme: one tile of flakes as an SVG data
// URL, repeated as a background and slid by CSS (components/xmas/xmas.css).
// Seeded, so the flakes sit in the same places on every launch.

function random(seed) {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v, digits = 1) => String(Number(v.toFixed(digits)));

/**
 * `soft` fades each flake towards its edge (the near ones, out of focus).
 * `shadow` puts a soft grey disc under each, so white flakes show on light grey.
 */
export function snowTile({ width, height, count, rMin, rMax, oMin, oMax, seed, soft = false, shadow = false }) {
  const next = random(seed);
  const between = (a, b) => a + (b - a) * next();
  let flakes = '';
  let shadows = '';
  for (let i = 0; i < count; i += 1) {
    const x = between(0, width);
    const y = between(0, height);
    const r = between(rMin, rMax);
    const o = Math.min(1, between(oMin, oMax));
    // Drawn again one tile away when it touches an edge: the tile has no seam.
    const reach = r * 1.8 + 1;
    const xs = [x, ...(x < reach ? [x + width] : []), ...(x > width - reach ? [x - width] : [])];
    const ys = [y, ...(y < reach ? [y + height] : []), ...(y > height - reach ? [y - height] : [])];
    for (const cx of xs) {
      for (const cy of ys) {
        if (shadow) shadows += `<circle cx="${n(cx)}" cy="${n(cy + 0.6)}" r="${n(r * 1.8, 2)}" fill="url(#s)"/>`;
        flakes += `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r, 2)}" fill-opacity="${n(o, 2)}"/>`;
      }
    }
  }
  const defs = [
    soft ? '<radialGradient id="f"><stop offset=".35" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>' : '',
    shadow ? '<radialGradient id="s"><stop offset=".5" stop-color="#2c2e42" stop-opacity=".28"/><stop offset="1" stop-color="#2c2e42" stop-opacity="0"/></radialGradient>' : '',
  ].join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${defs ? `<defs>${defs}</defs>` : ''}${shadows}<g fill="${soft ? 'url(#f)' : '#fff'}">${flakes}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
