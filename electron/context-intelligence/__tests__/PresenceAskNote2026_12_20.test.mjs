// "Is Piotr with us too?" (2026-12-20).
//
// Who is on the call or in the room is something only the user can see. Asked it as a call opened, the answer said
// "Piotr isn't with me on this call, so it's just me today" in 7 of 10 recordings, and he was on the call. Such a
// question, read in code, now carries one line that asks for two options, one for each way, as the two job modes
// already do for what only the user knows. Replayed on three such questions: a guess in 18 of 24 without the line,
// two labelled options and no guess in 36 of 36 with it.
//
// NATIVELY_PRESENCE_ASK_NOTE=0 turns it off. String work only: the same on macOS and Windows.
// Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, presenceAskNote: rawNote, PRESENCE_ASK_NOTE, PRESENCE_ASK_NOTE_AFTER_GREETING, PRESENCE_ASK_RE } = await load('context-intelligence/generation/prompt-composer.js');
// General mode unless a test says otherwise; either form of the line counts as "the line" where the greeting is not the point.
const presenceAskNote = (q, heard, conversation, modeId = 'general') => { const n = rawNote(q, heard, conversation, modeId); return n === PRESENCE_ASK_NOTE_AFTER_GREETING ? PRESENCE_ASK_NOTE : n; };

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_PRESENCE_ASK_NOTE: undefined };
const OFF = { NATIVELY_PRESENCE_ASK_NOTE: '0' };

describe('which questions ask who is here', () => {
  test('a named person, a relation, or "anyone else", and a word for being present', () => withEnv(ON, () => {
    for (const q of [
      'Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?',
      'Good morning Agnieszka. Is your husband joining us today?',
      'Is it just you today, or are we waiting for anyone else?',
      'Are we waiting on anyone?',
      'Is anyone else on the call from your side?',
      'Will your manager be joining?',
      'Is Sam here yet?',
      'Has Lena joined?',
      'Are Anna and Tom joining?',
      'Is Priya still with us?',
      'Has your manager joined us yet?',
      'Will Tom be joining us today?',
      'Before we start, are you on your own today?',
      'Will Mr Khoa be joining us?',
      'Will anyone else be joining from the city office?',
      'Will Mr Khoa be joining us later?',
      'Is Dr. Nwosu on the call yet?',
      'Is Anna Kowalska with us today?',
    ]) assert.equal(presenceAskNote(q, true, ''), PRESENCE_ASK_NOTE, q);
  }));
  test('the same words asking something else: nothing', () => withEnv(ON, () => {
    for (const q of [
      'Is Kafka here to stay?',
      'Is Monday coming up too fast?',
      'Are you on your own with the kids?',
      'Is the price here final?',
      'Is Postgres with you on that project?',
      'Is your team here in Berlin or remote?',
      'Is Sam with you on the pricing, or does he want more?',
      'Is Piotr here to sign?',
      'Is support here to help with setup too?',
      'Is Marco with you on this?',
      'Is everyone clear on the plan?',
      'How many people are joining the company this quarter?',
      'Can you hear me all right?',
      'Is the oven coming on Friday?',
      'Are you with us on the budget?',
      'Is Black Friday coming too soon for the launch?',
      'Is New York here in the plan as well as Boston, or only one?',
    ]) assert.equal(presenceAskNote(q, true, ''), '', q);
  }));
  test('typed, and the switch: nothing', () => {
    assert.equal(withEnv(ON, () => presenceAskNote('Is Piotr with us too?', false, '')), '');
    assert.equal(withEnv(OFF, () => presenceAskNote('Is Piotr with us too?', true, '')), '');
  });
  test('the person has said who they are on the other side\'s channel: the conversation shows it, nothing', () => withEnv(ON, () => {
    const c = '[INTERVIEWER]: Hi Marek, Piotr here, I can hear you fine.\n[ME]: Good, we are both on.\n[INTERVIEWER]: Is Piotr still with us?';
    assert.equal(presenceAskNote('Is Piotr still with us?', true, c), '');
    assert.equal(presenceAskNote('Are Anna and Piotr joining?', true, c), '');
    assert.equal(presenceAskNote('Is Anna still with us?', true, c), PRESENCE_ASK_NOTE);
    assert.equal(presenceAskNote('Is Mr Piotr still with us?', true, c), '');
    assert.equal(presenceAskNote('Is Piotr Wróbel still on the line?', true, c), '');
    assert.equal(presenceAskNote('Is Piotr still with us?', true, '[ME]: Piotr here too.\n[INTERVIEWER]: Is Piotr still with us?'), PRESENCE_ASK_NOTE, 'the user\'s own line is not that person speaking');
  }));
  test('the bracketed follow-up tail the app adds is not read as the question', () => withEnv(ON, () => {
    assert.equal(presenceAskNote('And the price? (follow-up to: "Is Piotr with us too?")', true, ''), '');
  }));
  test('which modes: General; the list can be replaced', () => {
    const q = 'Is Sam here yet?';
    withEnv(ON, () => { for (const m of ['sales', 'team-meet', 'recruiting', 'call-center', 'looking-for-work', 'technical-interview', 'lecture', 'seminar', undefined]) assert.equal(rawNote(q, true, '', m), '', String(m)); assert.equal(rawNote(q, true, '', 'general'), PRESENCE_ASK_NOTE); });
    withEnv({ NATIVELY_PRESENCE_ASK_MODES: 'general,sales' }, () => assert.equal(rawNote(q, true, '', 'sales'), PRESENCE_ASK_NOTE));
    withEnv({ NATIVELY_PRESENCE_ASK_MODES: '' }, () => assert.equal(rawNote(q, true, '', 'general'), ''));
  });
  test('the greeting sentence is there only when the question opens with a greeting', () => withEnv(ON, () => {
    for (const q of ['Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?', 'Good morning Agnieszka. Is your husband joining us today?', 'Hi Agnieszka, Marek here. Is it just you today?', 'Oh, hello! Is Sam here yet?']) assert.equal(rawNote(q, true, '', 'general'), PRESENCE_ASK_NOTE_AFTER_GREETING, q);
    for (const q of ['Before I start, is your husband joining us today?', 'And is anyone else joining from your side, or can I go through the dates?', 'Is Sam here yet?', 'Higher up the list: is Sam here yet?']) assert.equal(rawNote(q, true, '', 'general'), PRESENCE_ASK_NOTE, q);
    assert.ok(/never inside an option/.test(PRESENCE_ASK_NOTE_AFTER_GREETING) && !/greeting/i.test(PRESENCE_ASK_NOTE));
    assert.ok(/nothing before or after them/.test(PRESENCE_ASK_NOTE));
  }));
  test('what it says: two options, no fixed sentence to say', () => {
    assert.ok(PRESENCE_ASK_NOTE.startsWith('\n(It asks who is on the call or in the room. Only the user can see that'));
    assert.ok(/exactly two options/.test(PRESENCE_ASK_NOTE) && /exactly two options/.test(PRESENCE_ASK_NOTE_AFTER_GREETING));
    assert.ok(PRESENCE_ASK_RE.test('Is Piotr with us too?') && !PRESENCE_ASK_RE.test('is piotr with us too?'), 'a name is written with a capital');
  });
});

describe('in the composed prompt', () => {
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: new Date(2027, 2, 11, 10, 0), ...over,
  });
  const Q = 'Good morning Agnieszka, Marek here. Is your husband joining us today?';
  test('General carries it once under that question; every other mode is the same with the switch on and off', () => {
    let others = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = withEnv(ON, () => compose(modeId, Q));
      const off = withEnv(OFF, () => compose(modeId, Q));
      assert.equal(on.system, off.system, modeId);
      if (modeId === 'general') {
        assert.equal(on.user.split(PRESENCE_ASK_NOTE_AFTER_GREETING).length, 2);
        assert.ok(on.user.indexOf(PRESENCE_ASK_NOTE_AFTER_GREETING) > on.user.indexOf('# Question\n'));
        assert.equal(on.user.replace(PRESENCE_ASK_NOTE_AFTER_GREETING, ''), off.user);
      } else { assert.equal(on.user, off.user, modeId); assert.ok(!on.user.includes('It asks who is on the call'), modeId); others++; }
    }
    assert.ok(others >= 8);
  });
  test('any other question: the prompt is the same with the switch on and off', () => {
    let checked = 0;
    for (const q of ['Good morning, can you hear me all right?', 'Is Kafka here to stay?', 'How many rooms does your hotel have?']) {
      assert.equal(withEnv(ON, () => compose('general', q)).user, withEnv(OFF, () => compose('general', q)).user, q); checked++;
    }
    assert.equal(checked, 3);
  });
  test('typed: not there', () => withEnv(ON, () => {
    assert.ok(!compose('general', Q, { heardQuestion: false, typedByUser: true, conversationSummary: '' }).user.includes('It asks who is on the call'));
  }));
});

describe('the clean-up keeps the two options', () => {
  test('a greeting, then two labelled options: the labels stay on such a turn, and only on such a turn', async () => {
    const { keepsTwoOptionShape, PRESENCE_ASK_NOTE_OPENING } = await load('context-intelligence/generation/ownAnswerShape.js');
    assert.ok(PRESENCE_ASK_NOTE.startsWith('\n' + PRESENCE_ASK_NOTE_OPENING));
    assert.ok(PRESENCE_ASK_NOTE_AFTER_GREETING.startsWith('\n' + PRESENCE_ASK_NOTE_OPENING));
    const prompt = '# Question\nGood morning. Is your husband joining us today?' + PRESENCE_ASK_NOTE_AFTER_GREETING;
    const withGreeting = 'Good morning, Marek.\n**If he is here:** Yes, Piotr\'s joining us today, so we can go through the quote together.\n**If not:** No, it\'s just me today.';
    const plain = '**If Piotr is here:** It\'s the two of us today, Piotr and me.\n**If not:** It\'s just me today.';
    assert.equal(keepsTwoOptionShape(prompt, withGreeting), true);
    assert.equal(keepsTwoOptionShape(prompt, plain), true);
    assert.equal(keepsTwoOptionShape('# Question\nWhat does it cost?', withGreeting), false, 'no line in the prompt: the usual clean-up');
    assert.equal(keepsTwoOptionShape(prompt, 'Good morning, Marek. Yes, Piotr is here with me today.'), false, 'an ordinary answer is cleaned as usual');
  });
});

describe('the source', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('one switch, one call site', () => {
    assert.equal(src.split("process.env.NATIVELY_PRESENCE_ASK_NOTE === '0'").length, 2);
    assert.equal(src.split('presenceAskNote(d.resolvedQuestion').length, 2);
    assert.ok(!src.includes('\x08'));
  });
});
