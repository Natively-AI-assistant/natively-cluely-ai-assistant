// "Petr, how many people fail the final exam?" (2026-12-20).
//
// A job interview with the recruiter (the user), her chief instructor Petr and the candidate. The user opened with
// "I am Jana, and this is Petr, our chief instructor." The candidate's question to Petr was answered as the user's
// own, 2 of 2 recordings ("I'll look into how recent groups did on the final exam and get that back to you"), and the
// note of the interview then listed pass rates as something owed. None of the earlier signs applies: nobody had said
// the user's name, there was no greeting to a group and no round of questions. The user's own introduction of the
// person is the proof. NATIVELY_NAME_INTRODUCED_BY_USER=0 turns it off.
// String work only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { namedAddresseeNote, userIntroducesAnother } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_NAME_INTRODUCED_BY_USER = '0'; try { return fn(); } finally { delete process.env.NATIVELY_NAME_INTRODUCED_BY_USER; } };

const Q = 'Petr, how many people fail the final exam?';
const NOTES = '# Trainee tram driver, my notes\n- Course: 12 weeks, starts Monday 7 June 2027.\n- Next step: a simulator test with Petr Dvořák, on Thursday 25 or Friday 26 March 2027.';
const call = (...lines) => lines.join('\n');
const OPENING = ['[INTERVIEWER]: Dobrý den, I am Tomáš Novotný, I have an interview at ten.', '[ME]: Dobrý den Tomáš, welcome. I am Jana, and this is Petr, our chief instructor.', '[INTERVIEWER]: Nice to meet you both.'];
const KNOWN = { userName: 'Jana', modeId: 'recruiting' };

describe('the user introduced the person', () => {
  test('forms that cannot be the user naming themself', () => {
    for (const line of ['I am Jana, and this is Petr, our chief instructor.', "I'm Jana and this is Petr.", 'My name is Jana, this is Petr.', 'This is Petr, our chief instructor.', 'this is Petr, he runs the depot.', 'This is my colleague Petr.',
      'With me today is our instructor Petr.', 'With me is Petr.', 'Joining us is Petr.', 'Our chief instructor Petr is here too.', 'Petr is joining us for the second half.', 'Petr is sitting in today.', 'Let me introduce Petr.', "I'd like to introduce our instructor Petr."])
      assert.equal(userIntroducesAnother('Petr', `[ME]: ${line}`), true, line);
  });
  test('the user giving their own name, or only speaking of the person: not it', () => {
    for (const line of ['Hi, this is Petr.', 'Hello, this is Petr from the depot.', 'This is Petr speaking.', 'I am Petr, and this is Jana.', 'Is Petr joining us?', 'I spoke to Petr yesterday.', 'Petr said the course is full.', 'Thanks, Petr.'])
      assert.equal(userIntroducesAnother('Petr', `[ME]: ${line}`), false, line);
  });
  test('only the user\'s own lines count, and only a plain name', () => {
    assert.equal(userIntroducesAnother('Petr', '[INTERVIEWER]: I am Tomáš, and this is Petr, my brother.'), false);
    assert.equal(userIntroducesAnother('Pe.r', '[ME]: This is my colleague Pe.r.'), false);
    assert.equal(userIntroducesAnother('Petr', undefined), false);
  });
});

describe('the line under a question to that person', () => {
  test('added, in the wording the other signs use', () => {
    const note = namedAddresseeNote(Q, true, call(...OPENING), NOTES, KNOWN);
    assert.ok(note.startsWith('\n(It opens with "Petr,". The user introduced "Petr" to the others, so "Petr" is not the user. When "Petr" is a person, it was put to that person and not to the user:'), note);
    assert.ok(note.endsWith(')'));
  });
  test('every mode, with or without the app knowing the user\'s name', () => {
    for (const modeId of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar'])
      for (const userName of ['Jana', undefined]) assert.ok(namedAddresseeNote(Q, true, call(...OPENING), NOTES, { userName, modeId }).includes('The user introduced "Petr" to the others'), `${modeId} ${userName}`);
  });
  test('off, or without the introduction: nothing, as before', () => {
    assert.equal(off(() => namedAddresseeNote(Q, true, call(...OPENING), NOTES, KNOWN)), '');
    assert.equal(namedAddresseeNote(Q, true, call(OPENING[0], '[ME]: Dobrý den Tomáš, welcome.', OPENING[2]), NOTES, KNOWN), '');
  });
  test('a question that is the user\'s own is untouched', () => {
    for (const q of ['How many people fail the final exam?', 'Jana, how many people fail the final exam?', 'And what does Petr do on the course?']) assert.equal(namedAddresseeNote(q, true, call(...OPENING), NOTES, KNOWN), '', q);
  });
  test('the user has since answered a question put to that name: nothing (they may be speaking for them)', () => {
    const later = call(...OPENING, '[INTERVIEWER]: Petr, is the simulator hard?', '[ME]: Not really, most people settle in after ten minutes.');
    assert.equal(namedAddresseeNote(Q, true, later, NOTES, KNOWN), '');
  });
  test('typed: nothing', () => {
    assert.equal(namedAddresseeNote(Q, false, call(...OPENING), NOTES, KNOWN), '');
  });
});
