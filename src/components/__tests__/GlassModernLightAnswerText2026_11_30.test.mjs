// Liquid Glass and Modern paint a dark panel under BOTH app themes
// (interfaceThemeSurface). Until 2026-11-30 index.css still forced the answer
// text to #18181b under the light app theme, with !important, so a Windows
// user on either style with the light app theme read black answers on the
// dark panel (support report, 2026-11-30). The overlay also coloured the
// question bubble, inline code, quotes and answer labels by the app theme
// rather than by the panel.
//
// Source assertions plus arithmetic: the overlay is not unit-rendered here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const overlay = readFileSync(join(here, '..', 'NativelyInterface.tsx'), 'utf8');
const css = readFileSync(join(here, '..', '..', 'index.css'), 'utf8');

/** Every `selector { body }` rule in the sheet, comments stripped, at-rules flattened. */
function rules(sheet) {
  const out = [];
  const src = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) out.push({ selector: m[1].trim(), body: m[2] });
  return out;
}

/** Relative luminance of #rgb / #rrggbb / rgb(a)(r, g, b, …); null if not parseable. */
function luminance(value) {
  let r, g, b;
  const hex = value.match(/#([0-9a-f]{3}|[0-9a-f]{6})\b/i);
  const rgb = value.match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else if (rgb) {
    [r, g, b] = rgb.slice(1, 4).map(Number);
  } else {
    return null;
  }
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

for (const style of ['liquid-glass', 'modern']) {
  test(`${style}: every answer-card text colour is light, under either app theme`, () => {
    const hits = rules(css)
      .filter((r) => r.selector.includes(`[data-interface-theme="${style}"]`) && r.selector.includes('.ai-response-card'))
      .flatMap((r) => [...r.body.matchAll(/(?:^|;|\s)color:\s*([^;]+)/g)].map((c) => ({ selector: r.selector, value: c[1].trim() })));

    assert.ok(hits.length >= 3, `expected the ${style} answer-card colour rules, found ${hits.length}`);
    for (const { selector, value } of hits) {
      const l = luminance(value);
      assert.ok(l !== null, `unparseable colour ${value} on ${selector}`);
      // #60a5fa (the dark-panel link blue) is ~0.36; #18181b is ~0.009.
      assert.ok(l > 0.3, `${value} is too dark for the ${style} dark panel (luminance ${l.toFixed(3)}):\n${selector}`);
    }
  });

  test(`${style}: no light-app-theme rule recolours the answer card text`, () => {
    const lightOnly = rules(css).filter(
      (r) =>
        /\[data-theme=['"]light['"]\]/.test(r.selector) &&
        r.selector.includes(`[data-interface-theme="${style}"]`) &&
        r.selector.includes('.ai-response-card') &&
        /(?:^|;|\s)color:/.test(r.body),
    );
    assert.deepEqual(lightOnly.map((r) => r.selector), []);
  });
}

test('the panel, not the app theme, colours text drawn on it', () => {
  assert.ok(overlay.includes("const isLightSurface = interfaceThemeSurface(interfaceTheme, isLightTheme ? 'light' : 'dark') === 'light';"));
  // Message rows: question bubble text, borders, provider notices.
  assert.match(overlay, /<MessageRow[\s\S]{0,200}?isLightTheme=\{isLightSurface\}/);
  // Inline code and quotes in the shared markdown components.
  assert.ok(overlay.includes("font-mono ${isLightSurface ? 'text-slate-800' : ''}"));
  assert.ok(overlay.includes("my-1 ${isLightSurface ? 'border-slate-300 text-slate-600' : 'border-slate-700 text-slate-400'}"));
  // Answer labels.
  assert.ok(overlay.includes("const labelColorClass = isLightSurface ? 'text-slate-500' : 'text-slate-400';"));
  assert.ok(!/font-mono \$\{isLightTheme \?/.test(overlay), 'inline code still keyed on the app theme');
});
