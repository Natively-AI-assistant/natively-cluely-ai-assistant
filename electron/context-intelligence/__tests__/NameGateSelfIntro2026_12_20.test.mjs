// "Piotr, could you be there at eight on the first morning to let my team in?" (2026-12-20).
//
// A call with the user (Agnieszka), her husband Piotr on his own phone, and a contractor. Earlier on the other side's
// channel: "Hi Marek, Piotr here, I can hear you fine." The question to Piotr was answered as the user's own in 2 of
// 2 recordings ("I'll confirm I can be there to let your team in"). The line for a question put to someone else was
// not added: its gate asks for a sign that several people are in the meeting (a greeting to a group, or a round of
// questions), and this call has neither. A third sign: the person now asked has said who they are on the other
// side's channel. The user's own speech never arrives there.
//
// NATIVELY_NAME_GATE_SELF_INTRO=0 switches the sign off. String work only: the same on macOS and Windows.
// Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { namedAddresseeNote, introducesThemself } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_NAME_GATE_SELF_INTRO: undefined };
const OFF = { NATIVELY_NAME_GATE_SELF_INTRO: '0' };
const NOTES = '# Kitchen renovation, my notes\n- Budget: Piotr and I agreed at most PLN 60,000 for everything.\n- Start: Monday 10 May 2027.';
const KNOWN = { userName: 'Agnieszka Wróbel', modeId: 'general' };
const Q = 'Piotr, could you be there at eight on the first morning to let my team in?';
const call = (...lines) => lines.join('\n') + `\n[INTERVIEWER]: ${Q}`;
const OPENING = '[INTERVIEWER]: Dzień dobry Agnieszka, Marek from Dębowy Warsztat. Is Piotr with us too?';
const MARK = '(It opens with "Piotr,". The user is "Agnieszka", so "Piotr" is not the user.';

describe('the person asked has said who they are', () => {
  test('"Piotr here" on the other side\'s channel: the question to Piotr gets the line', () => withEnv(ON, () => {
    for (const intro of ['Hi Marek, Piotr here, I can hear you fine.', 'Hello, this is Piotr, sorry I am late.', 'It\'s Piotr, I just joined from the car.', 'Piotr speaking. Go ahead.', 'Hi, I\'m Piotr, Agnieszka\'s husband.']) {
      const note = namedAddresseeNote(Q, true, call(OPENING, '[ME]: Dzień dobry Marek.', `[INTERVIEWER]: ${intro}`), NOTES, KNOWN);
      assert.ok(note.includes(MARK), `${intro} -> ${note}`);
    }
  }));
  test('without it, the same call gets no line (as before), and with the switch off', () => {
    const quiet = call(OPENING, '[ME]: Dzień dobry Marek.', '[INTERVIEWER]: Good, let us start with the dates.');
    assert.equal(withEnv(ON, () => namedAddresseeNote(Q, true, quiet, NOTES, KNOWN)), '');
    const intro = call(OPENING, '[ME]: Dzień dobry Marek.', '[INTERVIEWER]: Hi Marek, Piotr here, I can hear you fine.');
    assert.equal(withEnv(OFF, () => namedAddresseeNote(Q, true, intro, NOTES, KNOWN)), '');
  });
  test('asking after them is not an introduction', () => withEnv(ON, () => {
    for (const line of ['Is Piotr here with us today?', 'Once Piotr is here we can start.', 'We have Piotr here on the plan as the contact.', 'I spoke with Piotr yesterday about this.']) {
      assert.equal(introducesThemself(line, 'Piotr'), false, line);
      assert.equal(namedAddresseeNote(Q, true, call(OPENING, '[ME]: Dzień dobry Marek.', `[INTERVIEWER]: ${line}`), NOTES, KNOWN), '', line);
    }
  }));
  test('the asker\'s own introduction does not open the gate for another name', () => withEnv(ON, () => {
    const c = call('[INTERVIEWER]: Dzień dobry Agnieszka, Marek here from Dębowy Warsztat.', '[ME]: Dzień dobry Marek.');
    assert.equal(namedAddresseeNote(Q, true, c, NOTES, KNOWN), '');
  }));
  test('said by the user on their own channel: not a sign', () => withEnv(ON, () => {
    const c = call(OPENING, '[ME]: Hi Marek, Piotr here too, he is next to me.');
    assert.equal(namedAddresseeNote(Q, true, c, NOTES, KNOWN), '');
  }));
  test('a question that opens with the user\'s own name is still theirs', () => withEnv(ON, () => {
    const c = [OPENING, '[ME]: Dzień dobry Marek.', '[INTERVIEWER]: Hi Marek, Piotr here, I can hear you fine.', '[INTERVIEWER]: Agnieszka, could you be there at eight on the first morning?'].join('\n');
    assert.equal(namedAddresseeNote('Agnieszka, could you be there at eight on the first morning?', true, c, NOTES, KNOWN), '');
  }));
  test('a one-to-one call where a topic word leads: still no line', () => withEnv(ON, () => {
    const c = ['[INTERVIEWER]: Hi Agnieszka, Marek here.', '[ME]: Hi Marek.', '[INTERVIEWER]: Pricing, could you tell me what you were quoted?'].join('\n');
    assert.equal(namedAddresseeNote('Pricing, could you tell me what you were quoted?', true, c, NOTES, KNOWN), '');
  }));
  test('what counts as an introduction', () => {
    for (const [line, yes] of [['Hi Marek, Piotr here, I can hear you fine.', true], ['Piotr here.', true], ['Piotr here too', true], ['This is Piotr.', true], ['it’s Piotr', true], ['I am Piotr', true], ['My name is Piotr.', true],
      ['Is Piotr here?', false], ['Piotr hereby agrees.', false], ['I think it\'s Piotr who signed.', false], ['It\'s Piotr\'s decision.', false], ['Piotrek here.', false], ['', false]]) assert.equal(introducesThemself(line, 'Piotr'), yes, line);
    assert.equal(introducesThemself('piotr here', 'piotr'), false, 'a lowercase word is no name');
    assert.equal(introducesThemself('Anne-Marie here, hello.', 'Anne-Marie'), true);
  });
});

describe('the source', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('one switch, read in the gate', () => {
    assert.equal(src.split("process.env.NATIVELY_NAME_GATE_SELF_INTRO !== '0'").length, 2);
    assert.equal(src.split('introducesThemself(line.text, name)').length, 2);
    assert.ok(!src.includes('\x08'));
  });
});
