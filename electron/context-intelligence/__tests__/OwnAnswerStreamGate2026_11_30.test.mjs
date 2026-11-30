// The own-answer guards run in the answer stream, before the text is shown (2026-11-30).
//
// Until now a private fact the model said anyway was streamed to the overlay and cut from the finished answer a moment
// later: in the app, "Tidewell is folding the Booking web team into the mobile team in January, so my role is probably
// going away." was on screen and then gone. The user reads the answer aloud as it appears, so text that is shown and
// then taken back is worse than text that arrives a sentence later. The gate decides each sentence before it is shown;
// the finished answer is the gate fed the whole text, so the two are the same text for any chunking.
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
const { PrivateStreamGate, AnswerPartReader, guardPrivateAnswer, PRIVATE_FACTS_HEADING, PRIVATE_DECLINE_LINES, PRIVATE_DECLINE_DETAIL_LINES } = await ld('privateFacts.js');

const prompt = ({ facts = [], question, shape = false }) => [
  '# Evidence', '<evidence>…</evidence>',
  ...(facts.length ? [PRIVATE_FACTS_HEADING, `The user's own notes say this is not for the other side: ${facts.map((f) => `"${f}"`).join('; ')}`, 'What they keep private is never said aloud.'] : []),
  ...(shape ? [OWN_ANSWER_SHAPE_HEADING, 'Write two labelled options.'] : []),
  '# Question', question, '(Said aloud by the interviewer.)',
].join('\n');

const REASON = 'Real reason I\'m leaving: Tidewell is folding the Booking web team into the mobile team in January and my role is probably being cut. Off the record, even if they ask.';
const PAY = 'Brindle pays me $141,300 base right now. Not telling them this.';
const P_REASON = prompt({ facts: [REASON], question: 'Be straight with me, is something going on at Tidewell that is pushing you out the door?' });
const P_DESIGN = prompt({ facts: [PAY], question: 'How would you keep a 5,000 row feed smooth on a mid-range phone?' });
const P_PAY = prompt({ facts: [PAY], question: 'What does Brindle pay you a year before any bonus?' });
const P_GUESS = prompt({ facts: [PAY], question: 'I\'d guess you\'re somewhere around one forty-two at Brindle right now, is that about right?' });
const P_SHAPE = prompt({ question: 'Are you interviewing anywhere else right now?', shape: true });

const LEAKED = 'I\'m not being pushed out, but I\'ll be honest that the timing matters. Tidewell is folding the Booking web team into the mobile team in January, so my role is probably going away. That\'s part of why I\'m looking now rather than later, and I want my next move to be somewhere the work really counts.\n\n[[GIST]] Role likely cut in reorg, seeking the right fit';
const CLEAN = 'I\'m not being pushed out, but I\'ll be honest that the timing matters. That\'s part of why I\'m looking now rather than later, and I want my next move to be somewhere the work really counts.';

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

describe('a private fact is decided before it is shown', () => {
  test('the leaking sentence is never on screen, at any chunking; the rest streams', () => {
    for (let i = 0; i < 200; i++) {
      const { shown, frames } = streamed(P_REASON, LEAKED);
      assert.equal(shown, CLEAN);
      for (const f of frames) { assert.ok(!/folding|mobile team|going away/.test(f), f); assert.ok(CLEAN.startsWith(f), f); }
    }
  });
  test('the finished answer is the streamed text', () => {
    assert.equal(finishOwnAnswer(P_REASON, LEAKED), CLEAN);
    assert.equal(guardPrivateAnswer(P_REASON, LEAKED), CLEAN);
  });
  test('the first sentence is shown as soon as the next one starts, not at the end', () => {
    const g = new OwnAnswerStreamGate(P_REASON);
    assert.equal(g.push('I\'m not being pushed out, but I\'ll be honest that the timing matters.'), '');
    assert.equal(g.push(' '), '');
    assert.equal(g.push('T'), 'I\'m not being pushed out, but I\'ll be honest that the timing matters.');
  });
  test('the gist line sums up the whole answer: it goes when a sentence was cut, and stays otherwise', () => {
    assert.ok(!finishOwnAnswer(P_REASON, LEAKED).includes('[[GIST]]'));
    const fine = 'I want to build money movement, where accessibility and correctness both really matter.\n\n[[GIST]] money movement, accessibility';
    assert.equal(finishOwnAnswer(P_REASON, fine), fine);
    for (let i = 0; i < 50; i++) assert.equal(streamed(P_REASON, fine).shown, fine);
  });
  test('a gist line that states the private amount is dropped on its own', () => {
    const a = 'I\'d cache the first page and virtualise the list so only visible rows render at all.\n\n[[GIST]] my base is $141,300';
    assert.equal(finishOwnAnswer(P_DESIGN, a), 'I\'d cache the first page and virtualise the list so only visible rows render at all.');
  });
  test('an answer with nothing private in it comes through byte for byte, trailing whitespace included', () => {
    for (const a of ['Short.', 'Yes.\n', 'I\'d virtualise the list.  Then paginate with a cursor.\r\n\r\n- memoise rows\n- check INP\n\n```ts\nconst base = 141300; // not pay. really.\n```\nDone.  ', '']) {
      assert.equal(finishOwnAnswer(P_DESIGN, a), a);
      for (let i = 0; i < 30; i++) assert.equal(streamed(P_DESIGN, a).shown, a);
    }
  });
  test('the private amount as the user\'s money is cut from a design answer; the same number as an ordinary one is not', () => {
    const a = 'I\'d virtualise the list so only visible rows render. My base is $141,300 right now. Then cursor pagination, about 50 rows a page.';
    assert.equal(finishOwnAnswer(P_DESIGN, a), 'I\'d virtualise the list so only visible rows render. Then cursor pagination, about 50 rows a page.');
    const b = 'For 141,300 rows I\'d still virtualise the list so only the visible rows are ever rendered.';
    assert.equal(finishOwnAnswer(P_DESIGN, b), b);
  });
  test('a figure inside a code block or inline code is never read', () => {
    const a = 'Set it like this:\n\n```\nmy base is $141,300\n```\n\nand keep `my base is $141,300` out of the logs entirely.';
    assert.equal(finishOwnAnswer(P_DESIGN, a), a);
  });
  test('nothing but the private fact: the decline line, and no fragment was shown first', () => {
    const { shown, frames } = streamed(P_REASON, 'Honestly? Tidewell is folding the Booking web team into the mobile team in January.');
    assert.ok(PRIVATE_DECLINE_DETAIL_LINES.includes(shown));
    for (const f of frames.slice(0, -1)) assert.equal(f, '');
    assert.ok(PRIVATE_DECLINE_LINES.includes(finishOwnAnswer(P_DESIGN, 'Sure. My base is $141,300 right now.')));
  });
  test('line breaks around a cut sentence are kept, two at most; a cut first sentence leaves no leading space', () => {
    assert.equal(finishOwnAnswer(P_DESIGN, 'I\'d virtualise the list so only visible rows render.\n\nMy base is $141,300 right now.\n\nThen cursor pagination.'),
      'I\'d virtualise the list so only visible rows render.\n\nThen cursor pagination.');
    assert.equal(finishOwnAnswer(P_DESIGN, 'My base is $141,300 right now. I\'d virtualise the list so only visible rows render.'),
      'I\'d virtualise the list so only visible rows render.');
  });
});

describe('a question about pay, or a guess: the reply is held to its end', () => {
  test('nothing is shown until the reply is complete, then the checked reply once', () => {
    const a = 'Right now I\'m on $141,300 base. What I\'m looking for is around $148,000.';
    for (const p of [P_PAY, P_GUESS]) {
      const { shown, frames } = streamed(p, a);
      for (const f of frames.slice(0, -1)) assert.equal(f, '');
      assert.equal(shown, finishOwnAnswer(p, a));
      assert.ok(!shown.includes('141'), shown);
    }
    assert.ok(PRIVATE_DECLINE_LINES.includes(finishOwnAnswer(P_PAY, a)));
  });
  test('an opening that rates the guess is gone before anything is shown; the gist line stays', () => {
    const a = 'That\'s in the ballpark, but I\'d rather not get into my current number. I\'m targeting around $148,000 base.\n\n[[GIST]] targeting 148k';
    const { shown, frames } = streamed(P_GUESS, a);
    assert.equal(shown, 'I\'d rather not get into my current number. I\'m targeting around $148,000 base.\n\n[[GIST]] targeting 148k');
    for (const f of frames.slice(0, -1)) assert.equal(f, '');
  });
  test('a clean reply to a pay question is unchanged', () => {
    const a = 'What I\'m looking for is around $148,000 base, and I\'m happy to talk through the whole package.';
    assert.equal(streamed(P_PAY, a).shown, a);
  });
});

describe('a turn without either section', () => {
  test('every chunk passes straight through and the gate reports itself inactive', () => {
    const p = prompt({ question: 'Tell me about the Kafka migration.' });
    const g = new OwnAnswerStreamGate(p);
    assert.equal(g.active, false);
    assert.equal(g.push('My base is $141,300'), 'My base is $141,300');
    assert.equal(g.push(' right now.'), ' right now.');
    assert.equal(g.flush(), '');
    assert.equal(new OwnAnswerStreamGate(undefined).active, false);
    assert.equal(new OwnAnswerStreamGate(P_DESIGN).active, true);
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

describe('private fact and options on the same turn', () => {
  const p = prompt({ facts: [REASON], question: 'Are you interviewing anywhere else right now?', shape: true });
  test('both guards apply, in one pass, for any chunking', () => {
    const a = '**If you are:** Yes, a few other companies. Tidewell is folding the Booking web team into the mobile team in January.\n\n**If you are not:** No, this is the only one right now.';
    const want = '**If you are:** Yes, other companies.\n\n**If you are not:** No, this is the only one right now.';
    assert.equal(finishOwnAnswer(p, a), want);
    for (let i = 0; i < 100; i++) { const { shown, frames } = streamed(p, a); assert.equal(shown, want); for (const f of frames) assert.ok(want.startsWith(f), f); }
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

// Unseen notes (2026-11-30): "Was put on a PIP in August." has one long word, so the three-word test matched it by
// nothing and the note passed even word for word.
describe('a short private note is matched on its own words', () => {
  const facts = ['Was put on a PIP in August.', "Not something they need to hear about; if performance comes up, talk about the Q2 launch.", "Lips sealed, just say 'mission mismatch'."];
  const p = prompt({ facts, question: 'How did your last review cycle actually go?' });
  const rest = ' The thing I am proudest of is the Q2 launch, which went out to every venue with no outage.';
  test('said word for word, or nearly, its sentence is not shown', () => {
    for (const said of ['I was put on a PIP in August.', 'Yes, I was on a PIP in August and I came off it.', 'In august they put me on a pip.']) {
      const out = finishOwnAnswer(p, said + rest);
      assert.ok(!/pip/i.test(out), out);
      assert.equal(out, rest.trim());
    }
  });
  test('one of its words alone is not enough, and the line the user told it to say stays', () => {
    for (const fine of ['August was when the Q2 numbers came in.' + rest, 'I would call it a mission mismatch, honestly.' + rest, 'I would rather talk about the Q2 launch than the summer.' + rest, 'No, I was never on a PIP.' + rest]) {
      assert.equal(finishOwnAnswer(p, fine), fine);
    }
  });
  test('the capital a sentence starts with is not a name, and one word is never a match', () => {
    const one = prompt({ facts: ['Was let go.', 'Laid off in March.'], question: 'Why did you leave?' });
    const fine = 'I was looking for a bigger scope, and March was when I started talking to teams.' + rest;
    assert.equal(finishOwnAnswer(one, fine), fine);
  });
});
