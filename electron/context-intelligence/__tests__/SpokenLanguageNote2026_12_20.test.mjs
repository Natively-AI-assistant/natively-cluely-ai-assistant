// "And your French, is it at B2?" when the résumé says B1 (2026-12-20).
//
// The level came out right and then the answer added "I'm working on it": a claim about the user that no document
// holds (5 of 13 recordings, 3 of 13 on "Do you speak any German?"). Replayed, interleaved: 6 of 16 without the line,
// 0 of 18 with it; the level, and an offer to learn if the role needs it, stay.
// Code checks what it can: the question asks how well the user speaks a named language, the record lists it at a
// level (or lists languages and not this one), and nothing in the record or in the user's own words speaks of learning
// it. NATIVELY_SPOKEN_LANGUAGE_NOTE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { spokenLanguagesAsked, languagesInRecord, spokenLanguageInRecord, spokenLanguageNote } = require(path.join(DIST, 'context-intelligence/generation/spokenLanguage.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const off = (fn) => { process.env.NATIVELY_SPOKEN_LANGUAGE_NOTE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_SPOKEN_LANGUAGE_NOTE; } };
// A made-up person and employer.
const RESUME = '# Ama Owusu\n- 2022 to now: Senior Supply Planner, Asantewaa Cocoa Processing.\n- Systems: SAP ERP (MM and PP modules), Excel (advanced).\n- Languages: English (fluent), Twi (native), French (B1)';
const POSTING = '# Supply Planning Lead, Brunnmatt Chocolatiers\n- German or French at B2 or above.';
const Q_FRENCH = 'And your French, is it at B2?';
const Q_GERMAN = 'Do you speak any German?';
const LINE_FRENCH = '\n(Checked for you: the user\'s record above gives the user\'s French as B1. Nothing above says they are learning or improving it, so the answer makes no such claim about them.)';
const LINE_GERMAN = '\n(Checked for you: the user\'s record above lists English, Twi, French and no German. Nothing above says they are learning or improving it, so the answer makes no such claim about them.)';
const note = (question, over = {}) => spokenLanguageNote({ question, heard: true, modeId: 'looking-for-work', record: RESUME, wholeRecord: true, ...over });

describe('the question', () => {
  test('names a spoken language and asks how well the user speaks it', () => {
    for (const [q, langs] of [[Q_FRENCH, ['French']], [Q_GERMAN, ['German']], ['How is your Spanish?', ['Spanish']], ['Are you fluent in Dutch or German?', ['Dutch', 'German']],
      ['What level is your Portuguese? (referring to: Lisbon)', ['Portuguese']], ['Which languages do you speak besides English?', ['English']], ['Is your German at C1?', ['German']]])
      assert.deepEqual(spokenLanguagesAsked(q), langs, q);
  });
  test('not it: a French client, a German office, no language named', () => {
    for (const q of ['Have you worked with French suppliers?', 'Would you move to the German office?', 'Which languages do you speak?', 'How is your Java these days?', 'Did the Polish plant report to you?'])
      assert.deepEqual(spokenLanguagesAsked(q), [], q);
  });
});

describe('the record', () => {
  test('the languages it names, and the level beside each', () => {
    assert.deepEqual(languagesInRecord(RESUME), ['English', 'Twi', 'French']);
    assert.deepEqual(spokenLanguageInRecord(RESUME, 'French'), { language: 'French', listed: true, level: 'B1', study: false });
    assert.deepEqual(spokenLanguageInRecord(RESUME, 'Twi'), { language: 'Twi', listed: true, level: 'native', study: false });
    assert.deepEqual(spokenLanguageInRecord(RESUME, 'German'), { language: 'German', listed: false, level: null, study: false });
    for (const [line, level] of [['Languages: German - C1, English - native', 'C1'], ['Fluent in German and English', 'fluent'], ['German: conversational', 'conversational'], ['Spoken languages: Hindi, German at B2', 'B2'], ['Native German speaker', 'native']])
      assert.equal(spokenLanguageInRecord(line, 'German').level, level, line);
  });
  test('a record that speaks of learning it is read as such', () => {
    assert.equal(spokenLanguageInRecord('Languages: English (fluent), French (B1, taking evening classes)', 'French').study, true);
    assert.equal(spokenLanguageInRecord('Languages: English (fluent), French (B1)\n- Currently learning German at the Goethe Institut', 'German').study, true);
    assert.equal(spokenLanguageInRecord('Languages: English (fluent), French (B1)\n- Currently learning German at the Goethe Institut', 'French').study, false);
  });
});

describe('the line', () => {
  test('listed at a level; and not listed where the record lists others', () => {
    assert.equal(note(Q_FRENCH), LINE_FRENCH);
    assert.equal(note(Q_GERMAN), LINE_GERMAN);
    assert.equal(note('Are you fluent in French or German?'),
      '\n(Checked for you: the user\'s record above gives the user\'s French as B1, and lists English, Twi, French and no German. Nothing above says they are learning or improving either, so the answer makes no such claim about them.)');
  });
  test('the record, or the user aloud, speaks of learning it: no line', () => {
    assert.equal(note(Q_FRENCH, { record: RESUME.replace('French (B1)', 'French (B1, weekly lessons)') }), '');
    assert.equal(note(Q_GERMAN, { record: RESUME + '\n- Learning German since January.' }), '');
    assert.equal(note(Q_GERMAN, { conversation: '[INTERVIEWER]: Any other languages?\n[ME]: I started German classes in January.' }), '');
    // What the interviewer said, or an earlier answer of the app, is not the user speaking.
    assert.equal(note(Q_GERMAN, { conversation: '[INTERVIEWER]: Are you learning German?\nAssistant: I am working on my German.' }), LINE_GERMAN);
  });
  test('listed with no level, a record that names no language, three languages asked: no line', () => {
    assert.equal(note(Q_FRENCH, { record: '# Ama Owusu\n- Languages: English, Twi, French' }), '');
    assert.equal(note(Q_GERMAN, { record: '# Ama Owusu\n- Systems: SAP ERP, Excel.' }), '');
    assert.equal(note('Do you speak French, German or Italian?'), '');
  });
  test('not heard, another mode, part of the record missing, the switch: no line', () => {
    assert.equal(note(Q_FRENCH, { heard: false }), '');
    for (const modeId of ['general', 'sales', 'recruiting', 'team-meet', 'call-center', 'lecture', 'seminar', undefined]) assert.equal(note(Q_FRENCH, { modeId }), '', String(modeId));
    assert.equal(note(Q_FRENCH, { wholeRecord: false }), '');
    assert.equal(off(() => note(Q_FRENCH)), '');
    assert.equal(note(Q_FRENCH, { env: { NATIVELY_SPOKEN_LANGUAGE_NOTE: '0' } }), '');
  });
});

describe('in the composed prompt', () => {
  const item = (id, sourceType, content, title) => ({ evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'], isDirectFact: true, finalScore: 0.9,
    trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], documentTitle: title, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
  const EV = [item('resume', 'RESUME', RESUME, 'ama-owusu-resume.md'), item('posting', 'REFERENCE_FILE', POSTING, 'brunnmatt-supply-planning-lead-job.md')];
  const compose = (q, modeId, evidence = EV) => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
    return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: evidence.length, profileSourceCount: 0, heardQuestion: true });
  };
  test('job modes: the line rides once under the question, and is the only difference', () => {
    let modes = 0;
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      for (const [q, line] of [[Q_FRENCH, LINE_FRENCH], [Q_GERMAN, LINE_GERMAN]]) {
        const on = compose(q, modeId); const without = off(() => compose(q, modeId));
        assert.equal(on.user.split(line).length, 2, `${modeId} ${q}`);
        assert.ok(on.user.indexOf(line) > on.user.indexOf('# Question'), modeId);
        assert.equal(on.user.replace(line, ''), without.user, `${modeId} ${q}`);
        assert.equal(on.system, without.system, modeId);
      }
      modes++;
    }
    assert.equal(modes, 2);
  });
  test('the posting naming German does not make it a language of the record', () => {
    assert.ok(compose(Q_GERMAN, 'looking-for-work').user.includes('lists English, Twi, French and no German'));
  });
  test('a question that is not about speaking a language gets no line', () => {
    assert.doesNotMatch(compose('Have you worked with French suppliers?', 'looking-for-work').user, /Nothing above says they are learning/);
  });
  test('every other mode: the prompt is the same with the switch on and off', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      if (modeId === 'looking-for-work' || modeId === 'technical-interview') continue;
      const on = compose(Q_FRENCH, modeId); const without = off(() => compose(Q_FRENCH, modeId));
      assert.equal(on.user, without.user, modeId); assert.equal(on.system, without.system, modeId);
      assert.doesNotMatch(on.user, /Nothing above says they are learning/, modeId);
      modes++;
    }
    assert.equal(modes, 7);
  });
});
