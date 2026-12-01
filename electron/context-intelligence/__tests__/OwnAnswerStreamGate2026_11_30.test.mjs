// The own-answer guards run in the answer stream, before the text is shown (2026-11-30).
//
// The user reads the answer aloud as it appears, so text that is shown and then taken back is worse than text that
// arrives a sentence later. The gate decides each line of a two-option answer before it is shown; the finished answer
// is the gate fed the whole text, so the two are the same text for any chunking.
// Since 2026-12-01 nothing in the user's notes is withheld, so the part of the gate that held back a private fact is gone.
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/OwnAnswerStreamGate2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const gen = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation');
const ld = (p) => import(pathToFileURL(path.join(process.env.OWN_GATE_DIST || gen, p)).href);
const { OwnAnswerStreamGate, OptionStreamGate, finishOwnAnswer, keepsTwoOptionShape, afterOptionLeadIn, OWN_ANSWER_SHAPE_HEADING } = await ld('ownAnswerShape.js');
const { AnswerPartReader } = await ld('privateFacts.js');

const prompt = ({ question, shape = false }) => [
  '# Evidence', '<evidence>…</evidence>',
  ...(shape ? [OWN_ANSWER_SHAPE_HEADING, 'Write two labelled options.'] : []),
  '# Question', question, '(Said aloud by the interviewer.)',
].join('\n');

const P_SHAPE = prompt({ question: 'Are you interviewing anywhere else right now?', shape: true });
// A prompt written the way the app wrote one until 2026-12-01, with a "Kept private" section: nothing reads it now.
const P_OLD_PRIVATE = `${prompt({ question: 'What does Brindle pay you a year before any bonus?' })}\n# Kept private by the user\nThe user's own notes say this is not for the other side: "Brindle pays me $141,300 base right now. Not telling them this."`;

// A fixed pseudo-random sequence: the same chunkings on every run and on both platforms.
let seed = 20261130;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const chunked = (text) => { const out = []; let i = 0; while (i < text.length) { const n = 1 + Math.floor(rnd() * (rnd() < 0.2 ? 40 : 6)); out.push(text.slice(i, i + n)); i += n; } return out; };
/** Everything shown, and what was on screen after each chunk. */
const streamed = (p, text, Gate = OwnAnswerStreamGate) => {
  const g = new Gate(p); let shown = ''; const frames = [];
  for (const c of chunked(text)) { shown += g.push(c); frames.push(shown); }
  shown += g.flush(); frames.push(shown);
  return { shown, frames };
};

describe('a turn without the two-option section', () => {
  test('every chunk passes straight through and the gate reports itself inactive', () => {
    const p = prompt({ question: 'Tell me about the Kafka migration.' });
    const g = new OwnAnswerStreamGate(p);
    assert.equal(g.active, false);
    assert.equal(g.push('My base is $141,300'), 'My base is $141,300');
    assert.equal(g.push(' right now.'), ' right now.');
    assert.equal(g.flush(), '');
    assert.equal(new OwnAnswerStreamGate(undefined).active, false);
    // Nothing in the user's notes is withheld: a prompt with the old private section is an ordinary turn.
    const old = new OwnAnswerStreamGate(P_OLD_PRIVATE);
    assert.equal(old.active, false);
    assert.equal(old.push('Brindle pays me $141,300 base.') + old.flush(), 'Brindle pays me $141,300 base.');
    assert.equal(finishOwnAnswer(P_OLD_PRIVATE, '[[PRIVATE]] I would rather not say.'), '[[PRIVATE]] I would rather not say.');
    assert.equal(new OwnAnswerStreamGate(P_SHAPE).active, true);
  });
});

describe('the two options: cleaned in the stream', () => {
  const TWO = '**If you are talking to other companies:** Yes, I\'m in a few other processes right now, so timing matters.\n\n**If you are not:** No, this is the only one I\'m pursuing at the moment.';
  test('an invented count of other employers is taken out before it is shown', () => {
    const want = TWO.replace('a few other processes', 'other processes');
    for (let i = 0; i < 100; i++) {
      const { shown, frames } = streamed(P_SHAPE, TWO);
      assert.equal(shown, want);
      for (const f of frames) { assert.ok(!f.includes('a few other'), f); assert.ok(want.startsWith(f), f); }
    }
    assert.equal(finishOwnAnswer(P_SHAPE, TWO), want);
  });
  test('a note to itself leaves its option when the option still says something; an option that would be empty is not touched', () => {
    const a = '**If you are authorized:** Yes, I\'m authorized to work here. This needs confirming before answering.\n\n**If you are not:** I am not sure what the user\'s status is.';
    const want = '**If you are authorized:** Yes, I\'m authorized to work here.\n\n**If you are not:** I am not sure what the user\'s status is.';
    assert.equal(finishOwnAnswer(P_SHAPE, a), want);
    for (let i = 0; i < 100; i++) { const { shown, frames } = streamed(P_SHAPE, a); assert.equal(shown, want); for (const f of frames) assert.ok(want.startsWith(f), f); }
  });
  test('an ordinary answer on the same turn is released after its first characters and never changed', () => {
    const a = 'I\'m talking to a few other companies, and I\'d like to decide by mid-December.';
    assert.equal(finishOwnAnswer(P_SHAPE, a), a);
    const g = new OptionStreamGate(P_SHAPE);
    assert.equal(g.push('I'), 'I');
    assert.equal(g.push('\'m talking to a few other'), '\'m talking to a few other');
    const bold = '**Honestly** I\'m talking to a few other companies.';
    assert.equal(finishOwnAnswer(P_SHAPE, bold), bold);
  });
  test('without the section in the prompt the same two options are not touched', () => {
    assert.equal(finishOwnAnswer(prompt({ question: 'Anywhere else?' }), TWO), TWO);
  });
  test('code after the options is left exactly as it came', () => {
    const a = '**If you want the short version:** Use a few other teams\' hook.\n```ts\nconst several other teams = 1;  // a few other teams. really.\n```\n';
    const out = finishOwnAnswer(P_SHAPE, a);
    assert.ok(out.includes('const several other teams = 1;  // a few other teams. really.'), out);
    for (let i = 0; i < 30; i++) assert.equal(streamed(P_SHAPE, a).shown, out);
  });
  test('a sentence in front of two "If" options: the options keep their labels and nothing shown is cut', () => {
    const a = 'That depends on something only you know, so here are two ways to say it.\n\n**If you are authorized:** Yes, I am.\n\n**If you are not:** I would need sponsorship.';
    assert.ok(afterOptionLeadIn(a)?.startsWith('**If you are authorized:**'));
    assert.equal(keepsTwoOptionShape(P_SHAPE, a), true);
    assert.equal(keepsTwoOptionShape(prompt({ question: 'x' }), a), false);
    assert.equal(finishOwnAnswer(P_SHAPE, a), a);
    assert.equal(afterOptionLeadIn('One line.\n\n**Situation:** a\n\n**Result:** b'), null);
  });
});

describe('what the gate showed is final', () => {
  const p = prompt({ question: 'Is there anything at home that affects a move to Denver?', shape: true });
  const ONE = "**Yes, there is something at home:** My mom has early-onset Alzheimer's and I'm her main caregiver, so she'd come to Denver with me.";
  test('one labelled option on its own, once shown, keeps its label in the clean-up of the finished answer', () => {
    // Not shown yet: one label is not the two-option shape, so the engine's clean-up may take the label off.
    assert.equal(keepsTwoOptionShape(p, ONE), false);
    const { shown } = streamed(p, ONE);
    assert.equal(shown, ONE);
    assert.equal(keepsTwoOptionShape(p, ONE), true);
    assert.equal(keepsTwoOptionShape(p, ONE.replace(/\s+/g, '  ')), true, 'whitespace does not matter');
    assert.equal(finishOwnAnswer(p, ONE), ONE);
  });
  test('only that text, and only for that prompt', () => {
    assert.equal(keepsTwoOptionShape(p, ONE.replace('Denver', 'Austin')), false);
    assert.equal(keepsTwoOptionShape(prompt({ question: 'Another question?', shape: true }), ONE), false);
    // A turn without the section remembers nothing.
    const plain = prompt({ question: 'Tell me about the Kafka migration.' });
    streamed(plain, ONE);
    assert.equal(keepsTwoOptionShape(plain, ONE), false);
  });
});

describe('the piece reader', () => {
  test('pieces and separators joined are the text, for any chunking; a separator is complete only when the next piece starts', () => {
    const text = 'One.  Two!\r\nThree? Four\n\n  Five. ';
    for (let i = 0; i < 100; i++) {
      const r = new AnswerPartReader(); let joined = '';
      for (const c of chunked(text)) for (const [part, sep] of r.push(c)) joined += part + sep;
      const tail = r.flush(); if (tail) joined += tail[0] + tail[1];
      assert.equal(joined, text);
    }
    const r = new AnswerPartReader();
    assert.deepEqual(r.push('One. '), []);
    assert.deepEqual(r.push('T'), [['One.', ' ']]);
    assert.deepEqual(r.push('wo\n'), [['Two', '\n']]);
  });
});

describe('the engine shows only what the gate let through', () => {
  const root = fs.existsSync(path.resolve(process.cwd(), 'electron/IntelligenceEngine.ts')) ? process.cwd() : null;
  const src = root ? fs.readFileSync(path.resolve(root, 'electron/IntelligenceEngine.ts'), 'utf8') : '';
  test('the live stream, an adopted prefetch, the short-answer paint and the prefetch result all go through it', { skip: !root }, () => {
    assert.ok(/new \(require\('\.\/context-intelligence\/generation\/ownAnswerShape'\)[^\n]*\)\.OwnAnswerStreamGate\(wtaV3Prompt\?\.user\)/.test(src), 'the gate is built from this turn\'s prompt');
    assert.ok(src.includes('token = ownGate.push(token);'), 'live tokens are gated');
    assert.ok(src.includes('ownGate ? ownGate.push(adoptedSoFar) : adoptedSoFar'), 'an adopted prefetch is gated');
    assert.ok(src.includes('const ownTail = ownGate.flush();') && src.includes("paintBuffered(ownTail, 'all');"), 'the tail is shown at the end of the stream');
    assert.ok(src.includes('unpainted = ownFinished(unpainted);'), 'an answer that never streamed is checked before its one paint');
    assert.ok(src.includes('completeSpeculativeRun(generationId, question, confidence, ownFinished(fullAnswer)'), 'a prefetch result is the checked text');
    assert.ok(!src.includes('trimOptionLeadIn'), 'no after-the-fact lead-in cut');
  });
  test('a regenerated answer is checked before its one paint, and a deadline with nothing shown paints no held text', { skip: !root }, () => {
    assert.ok(src.includes('emitChunk(ownFinished(regenerated));'), 'the regenerated answer is the checked text');
    assert.ok(src.includes('if (ownGate && !streamAborted && !(liveDeadlineFired && !emittedStreamingToken) && (!isSpeculative || speculativeStreamingLive)) {'), 'the tail is not painted after a deadline that showed nothing');
  });
});


