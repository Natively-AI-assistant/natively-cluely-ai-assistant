// "Why now?" keeps its own subject (2026-12-18).
//
// A short heard "Why X?" in Looking for work ("Why Bristol?", "Why us?", "Why now?", "Why this role?") names what it
// asks about. Two words long, it passed every own-subject guard of the resolver and left as "Why now? (referring to:
// Six Sigma)", the topic of an earlier, unrelated answer. Replayed right after a question about a certificate, "Why
// now?" was answered about the certificate in 6 of 7 with that tail, 0 of 7 without it.
// "Why is that?", "Why not?", "Why the change?" point back and resolve as before. Typed questions and every other mode
// are unchanged. NATIVELY_WHY_OWN_SUBJECT=0 turns it off.
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/WhyKeepsItsSubject2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const state = require(path.join(DIST, 'context-intelligence/question/conversation-state.js'));

const without = (name, fn) => { const before = process.env[name]; process.env[name] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };

describe('a short "Why X?" keeps its own subject', () => {
  const st = { ...state.emptyState({ userId: 'u1', sessionId: 's' }), activeTopic: 'Six Sigma', activeEntities: ['Six Sigma'], previousQuestion: 'What did the Six Sigma training cover?' };
  const HEARD_LFW = { heard: true, modeId: 'looking-for-work' };
  const resolve = (q, opts = HEARD_LFW) => state.resolveReference(q, st, undefined, opts);
  test('no earlier topic is attached to it', () => {
    for (const q of ['Why Bristol?', 'Why us?', 'Why now?', 'Why cold chain?', 'Why this role?', 'Why Manhattan?', 'And why Bristol?', 'Why here?']) {
      const r = resolve(q); assert.equal(r.resolved, q, q); assert.equal(r.usedState, false, q);
    }
  });
  test('a "why" that points back resolves as before', () => {
    for (const q of ['Why is that?', 'Why not?', 'Why that one?', 'Why so long?', 'Why?', 'Why the change?', 'Why them?', 'Why this?']) {
      const on = resolve(q); const off = without('NATIVELY_WHY_OWN_SUBJECT', () => resolve(q));
      assert.deepEqual(on, off, q);
    }
  });
  test('with the switch off the earlier reading comes back', () => {
    const r = without('NATIVELY_WHY_OWN_SUBJECT', () => resolve('Why Bristol?'));
    assert.equal(r.usedState, true); assert.match(r.resolved, /\(referring to: Six Sigma\)$/);
  });
  test('only a heard question in Looking for work: typed, and every other mode, resolve as before', () => {
    const others = [{ heard: false, modeId: 'looking-for-work' }, { heard: true, modeId: 'technical-interview' }, { heard: true, modeId: 'sales' }, { heard: true, modeId: 'general' },
      { heard: true, modeId: 'lecture' }, { heard: true }, { modeId: 'looking-for-work' }, null];
    for (const opts of others) for (const q of ['Why Bristol?', 'Why Python?', 'Why annual?', 'Why us?', 'Why now?']) {
      const on = resolve(q, opts); const off = without('NATIVELY_WHY_OWN_SUBJECT', () => resolve(q, opts));
      assert.deepEqual(on, off, `${q} ${JSON.stringify(opts)}`);
      assert.equal(on.usedState, true, `${q} ${JSON.stringify(opts)}`);
    }
  });
  test('the orchestrator hands the resolver the mode with the heard mark', () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../orchestration/orchestrator.ts'), 'utf8');
    assert.match(src, /resolveAgainstSession\(req\.sessionId, rawQ, req\.scope, \{ heard: req\.questionHeard === true, modeId: req\.modeId, speech: req\.speech \}\)/);
  });
});
