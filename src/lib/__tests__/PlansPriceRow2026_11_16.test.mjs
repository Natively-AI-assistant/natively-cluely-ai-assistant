// src/lib/__tests__/PlansPriceRow2026_11_16.test.mjs
//
// Settings › Plans & Billing, the plan cards' price row (2026-11-16):
//   - Yearly put "2 months free" at the row's right edge; a narrow card split
//     "/ year" across two lines and wrapped the pill. Yearly now shows
//     "$x / month" and "$y / year" taking turns in one cell, with
//     "months free" pinned above them, so the card keeps the packs' height.
//   - Hourly swaps the cards, so no price stayed mounted to roll the way
//     Monthly / Yearly's odometer does. The incoming cards now roll from the
//     prices they replace, slot by slot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', '..', rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

const code = stripComments(read('components/settings/NativelyApiSettings.tsx'));
const css = read('components/settings/apiTier.css');

test('Yearly: "/ month" and "/ year" take turns in one cell, "months free" stays put', () => {
  assert.doesNotMatch(code, /api-tier-save-inline/, 'the right-edge pill is gone');
  // Both faces share one grid cell, so the row is one price line tall.
  assert.match(code, /\(\[\['month', yearlyPerMonth, '\/ month'\], \['year', plan\.yearlyPrice, '\/ year'\]\] as const\)\.map/);
  assert.match(code, /data-face=\{face\}\s*className="col-start-1 row-start-1 /);
  assert.match(code, /opacity: on \? 1 : 0,/);
  // Screen readers get one sentence, not two alternating faces.
  assert.match(code, /<span className="sr-only">\{`\$\{yearlyPerMonth\} a month, billed \$\{plan\.yearlyPrice\} a year, \$\{YEARLY_MONTHS_FREE\} months free`\}<\/span>/);
  assert.match(code, /<span className="api-tier-yearly-save" aria-hidden="true">/);
  assert.match(css, /\.api-tier-yearly-save \{\s*position: absolute;/);
  // The faces swap on a timer that holds while the window is hidden.
  assert.match(code, /if \(!document\.hidden\) setYearlyFace\(\(f\) => \(f === 'month' \? 'year' : 'month'\)\);/);
  assert.match(css, /\.api-tier-amount \{[^}]*line-height: 32px;/);
});

test('Hourly and back: the incoming cards roll from the prices they replace', () => {
  assert.match(code, /const \[priceFrom, setPriceFrom\] = useState<readonly string\[\]>\(\[\]\);/, 'no roll on first paint');
  assert.match(code, /if \(next === 'hourly'\) \{\s*setPriceFrom\(PLANS\.map\(\(p\) => \(billingCycle === 'yearly' \? p\.yearlyPrice : p\.price\)\)\);/);
  assert.match(code, /if \(packsView\) \{\s*setPriceFrom\(PRO_PACKS\.map\(\(p\) => `\$\$\{p\.price\}`\)\);/);
  // Monthly <-> Yearly remounts the price row: an old Hourly visit's pack
  // prices must not roll in there.
  assert.match(code, /setViewSwitched\(true\);\s*\} else \{\s*setPriceFrom\(\[\]\);\s*\}/);
  // One line: onBuy's arrow holds a '>', so [^>] can't span the tag.
  assert.match(code, /<ProPacks [^\n]*rollFrom=\{priceFrom\}[^\n]*\/>/);
  assert.match(code, /<RollingPrice price=\{`\$\$\{p\.price\}`\} from=\{rollFrom\[i\] \?\? `\$\$\{p\.price\}`\} \/>/);
  assert.match(code, /<RollingPrice price=\{price\} from=\{priceFrom\[PLANS\.indexOf\(plan\)\] \?\? price\} \/>/);
  // Monthly <-> Yearly still sets the cycle and tells plans_visit.
  assert.match(code, /plansVisit\.cycleSwitched\(next\);\s*setBillingCycle\(next\);/);
});
