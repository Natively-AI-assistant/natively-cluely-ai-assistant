// "Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?" (2026-12-20).
//
// A greeting in the other person's language, then English. The answer came back wholly in Polish: 1 of 2 recordings,
// then 12 of 12 and 10 of 12 when the prompt was replayed. One line under such a question says that apart from its
// greeting it is in English. Replayed twelve times each way: Polish 10 of 12 without it, 0 of 12 with it.
//
// NATIVELY_GREETING_LANGUAGE_NOTE=0 turns it off. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, greetingLanguageNote, GREETING_LANGUAGE_NOTE, FOREIGN_GREETING_RE } = await load('context-intelligence/generation/prompt-composer.js');

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_GREETING_LANGUAGE_NOTE: undefined };
const OFF = { NATIVELY_GREETING_LANGUAGE_NOTE: '0' };

describe('when it is added', () => {
  test('a greeting from another language, then English', () => withEnv(ON, () => {
    for (const q of [
      'Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?',
      'Hola, is that Andesrueda? The battery on my e-bike will not charge at all, could you help me with that?',
      'Bonjour Claire, thanks for making the time. What would the monthly price be for our two sites?',
      'Namaste, this is Ravi from the supplier side. Could you tell me where the order stands?',
      'Guten Morgen, could you walk me through what you have built with Kafka?',
      'Oh, buongiorno! Have you had a chance to read the brief that we sent about the launch?',
      'Salaam alaikum, how are you? Is this still a good time for your team?',
      'Xin chào, thank you for driving up. What are you roasting on today, and how much would you like to spend?',
    ]) assert.equal(greetingLanguageNote(q, true), GREETING_LANGUAGE_NOTE, q);
  }));
  test('a question that goes on in the greeting\'s language: nothing', () => withEnv(ON, () => {
    for (const q of [
      'Dzień dobry Agnieszka, czy Piotr jest dzisiaj z nami?',
      'Hola, ¿me puede ayudar con la batería de mi bicicleta? No carga nada.',
      'Bonjour, est-ce que vous pouvez me donner le prix pour nos deux sites ?',
      'Guten Tag, was kostet das im Monat und wie lange ist die Laufzeit?',
      'Hallo, is dit de helpdesk? We hebben een probleem in het systeem van de winkel.',
      'Ciao, come stai? Hai avuto tempo di leggere il documento?',
      'Olá, tudo bem? Você pode me dizer onde está o pedido?',
    ]) assert.equal(greetingLanguageNote(q, true), '', q);
  }));
  test('a greeting alone, or with a name: nothing', () => withEnv(ON, () => {
    for (const q of ['Dzień dobry!', 'Hola Camila.', 'Bonjour, bonjour.', 'Namaste Ravi, namaste.']) assert.equal(greetingLanguageNote(q, true), '', q);
  }));
  test('an English question with no such greeting: nothing', () => withEnv(ON, () => {
    for (const q of ['Good morning Ama, can you hear me all right?', 'Hi Kaito, thanks for joining. Are you ready with your questions?', 'Is Piotr with us too, and could you tell me where the order stands?', 'We met in Hola Bar. What would you like to do about the price?', 'Did you say hola to the team from our side?']) assert.equal(greetingLanguageNote(q, true), '', q);
  }));
  test('typed: nothing', () => withEnv(ON, () => {
    assert.equal(greetingLanguageNote('Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?', false), '');
  }));
  test('the bracketed follow-up tail the app adds is not read as the question', () => withEnv(ON, () => {
    assert.equal(greetingLanguageNote('Dzień dobry! (follow-up to: "What would you like to do about the price, and where does that leave your team?")', true), '');
  }));
  test('the switch', () => withEnv(OFF, () => {
    assert.equal(greetingLanguageNote('Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?', true), '');
  }));
  test('what it says: which language the question is in; it orders no language, quotes nothing', () => {
    assert.equal(GREETING_LANGUAGE_NOTE, '\n(Apart from its greeting this is in English. A greeting in another language does not change the language to answer in.)');
    assert.ok(!/answer in English|reply in English|"/i.test(GREETING_LANGUAGE_NOTE));
    assert.ok(FOREIGN_GREETING_RE.test('Dzień dobry Agnieszka') && FOREIGN_GREETING_RE.test('dzien dobry') && !FOREIGN_GREETING_RE.test('Holacracy is new to us') && !FOREIGN_GREETING_RE.test('Good morning'));
  });
});

describe('in the composed prompt', () => {
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: new Date(2027, 2, 11, 10, 0), ...over,
  });
  const Q = 'Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?';
  test('every mode carries it once under that question; the system prompt is the same with and without', () => {
    let carried = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = withEnv(ON, () => compose(modeId, Q));
      const off = withEnv(OFF, () => compose(modeId, Q));
      assert.equal(on.user.split(GREETING_LANGUAGE_NOTE).length, 2, modeId);
      assert.ok(on.user.indexOf(GREETING_LANGUAGE_NOTE) > on.user.indexOf('# Question\n'), modeId);
      assert.equal(on.user.replace(GREETING_LANGUAGE_NOTE, ''), off.user, modeId);
      assert.equal(on.system, off.system, modeId);
      carried++;
    }
    assert.equal(carried, Object.keys(MODE_POLICIES).length);
    assert.ok(carried >= 9);
  });
  test('any other question: the prompt is the same with the switch on and off', () => {
    let checked = 0;
    for (const q of ['Good morning, can you hear me all right?', 'Dzień dobry Agnieszka, czy Piotr jest z nami?', 'How many rooms does your hotel have?']) {
      assert.equal(withEnv(ON, () => compose('general', q)).user, withEnv(OFF, () => compose('general', q)).user, q); checked++;
    }
    assert.equal(checked, 3);
  });
  test('typed: not there', () => withEnv(ON, () => {
    assert.ok(!compose('general', Q, { heardQuestion: false, typedByUser: true, conversationSummary: '' }).user.includes(GREETING_LANGUAGE_NOTE));
  }));
});

describe('the source', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('one switch, one call site', () => {
    assert.equal(src.split("process.env.NATIVELY_GREETING_LANGUAGE_NOTE === '0'").length, 2);
    assert.equal(src.split('greetingLanguageNote(d.resolvedQuestion').length, 2);
    assert.ok(!src.includes('\x08'));
  });
});
