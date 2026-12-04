// The "What's stopping you?" card (2026-12-04, pricing telemetry): how it
// closes, what the host does with each close, and that it can only appear in
// the launcher. Who is asked and what each tap sends are pinned as pure
// functions in src/lib/cards/__tests__/purchaseReason.test.mjs.
//
// Source assertions: renderer only, no platform branch, so the same on macOS
// and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// Windows checkouts can carry CRLF.
const read = (rel) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');
const card = read('../PurchaseReasonToaster.tsx');
const host = read('../OrchestratedToasterHost.tsx');
const app = read('../../../App.tsx');

test('the card reports once, after the genie, and the first tap wins', () => {
  assert.match(card, /onClosed=\{\(\) => \{ if \(choiceRef\.current\) onClose\(choiceRef\.current\); \}\}/);
  assert.match(card, /if \(choiceRef\.current\) return;\n\s*choiceRef\.current = choice;/);
});

test('Escape, the backdrop and the close button are "Not now"; only its own button is "Don\'t ask again"', () => {
  assert.match(card, /const notNow = \(\) => choose\(\{ outcome: 'dismissed' \}\);/);
  assert.match(card, /if \(e\.key === 'Escape'\) notNow\(\);/);
  assert.match(card, /onBackdropClick=\{notNow\}/);
  assert.match(card, /aria-label=\{t\('Close'\)\}/);
  assert.equal((card.match(/choose\(\{ outcome: 'never' \}\)/g) || []).length, 1);
  assert.match(card, /onClick=\{\(\) => choose\(\{ outcome: 'never' \}\)\}>\{t\("Don't ask again"\)\}/);
  assert.match(card, /onPick=\{\(\) => choose\(\{ outcome: 'answered', answer \}\)\}/);
});

test('the host sends one purchase_reason per close, none for a forced card, then records the card outcome', () => {
  const fn = host.slice(host.indexOf('const closePurchaseReason'), host.indexOf('const openSettings'));
  assert.ok(fn.length > 0, 'closePurchaseReason exists');
  assert.equal((fn.match(/funnelTrack\?\.\('purchase_reason'/g) || []).length, 1, 'one event');
  assert.match(fn, /if \(!forced\) \{[\s\S]*funnelTrack[\s\S]*\}\n\s*const outcome = PURCHASE_REASON_CARD_OUTCOME\[choice\.outcome\];/);
  assert.match(fn, /orch\.getUserState\(\)\.lastCheckout/);
  assert.match(fn, /closeWith\('purchase_reason'\)\(outcome === 'later' \? undefined : outcome\);/);
  assert.match(host, /case 'purchase_reason':\n\s*return <PurchaseReasonToaster isOpen=\{true\} onClose=\{closePurchaseReason\} \/>;/);
});

test('launcher only: the overlay window returns before the card host is mounted', () => {
  const overlayReturn = app.indexOf('if (isOverlayWindow) {\n    return (');
  const hostMount = app.indexOf('<OrchestratedToasterHost');
  assert.ok(overlayReturn > 0 && hostMount > 0, 'both found');
  assert.ok(overlayReturn < hostMount, 'the overlay renders its own tree and never reaches the host');
  assert.equal((app.match(/<OrchestratedToasterHost/g) || []).length, 1, 'one host, in the main render');
});
