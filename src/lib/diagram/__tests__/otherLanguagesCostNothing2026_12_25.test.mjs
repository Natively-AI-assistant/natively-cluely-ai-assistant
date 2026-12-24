// Importing the drawing rules makes none of the Spanish and Russian patterns: the 142 of
// them took 17 to 30 ms at every start of the app and of the overlay (2026-12-25). An
// English question needs a few of them, a Spanish one what its sentence reaches.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const Real = globalThis.RegExp;
let made = 0;
globalThis.RegExp = new Proxy(Real, { construct(target, args) { if (String(args[0]).includes('\\p{L}')) made++; return Reflect.construct(target, args); } });
const { resolveOtherLanguageRequest, saysNoDrawing } = await import('../diagramRequestI18n.mjs');
const atImport = made;
const during = (fn) => { made = 0; const result = fn(); return [made, result]; };

test('nothing at import, a few for an English question', () => {
  assert.equal(atImport, 0);
  const [patterns, request] = during(() => [resolveOtherLanguageRequest({ question: 'How does the payment service handle retries?' }), saysNoDrawing('Keep it short.')]);
  assert.deepEqual(request, [null, false]);
  assert.ok(patterns <= 4, `${patterns} made`);
});

test('a Spanish and a Russian request are read as before, and each pattern is made once', () => {
  const ask = () => ['Dibuja la arquitectura de un acortador de URLs', 'Нарисуй схему сервиса заказов'].map((question) => Boolean(resolveOtherLanguageRequest({ question })?.enabled));
  const [first, asked] = during(ask);
  assert.deepEqual(asked, [true, true]);
  assert.ok(first > 0);
  assert.equal(during(ask)[0], 0, 'the second time nothing is made');
  globalThis.RegExp = Real;
});
