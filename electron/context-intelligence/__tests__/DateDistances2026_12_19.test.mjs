// How long ago a dated item was, counted in code (2026-12-19).
//
// The model was left to subtract dates. A quote "dated 12 February 2027 ... Valid for 30 days", the meeting on
// 11 March: the opening answer volunteered "the quote was valid for 30 days, so it's run out by now", and the typed
// "is the quote still in date" then said "No, it's run out" (it runs to 14 March). For each PAST date in the user's
// documents written with day, month and year, the number of days since then now stands next to the Today sentence:
// "12 February 2027 was 27 days ago". Replayed on every question of that meeting: "is the quote still in date" No 6
// of 6 without, Yes 6 of 6 with; the opening remark 4 of 6 without, 0 of 6 with; other questions unchanged.
//
// Past dates only: counting the days to dates ahead fixed nothing and made answers hang plans on those dates (judge:
// 34 minor remarks against 22 in 24 recordings). Only dates with a year; the nearest six within a year.
// NATIVELY_DATE_DISTANCES=0 turns it off. Calendar arithmetic on local dates: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/DateDistances2026_12_19.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, dateDistancesNote, todayNotice, DATE_DISTANCES_MAX_ITEMS, DATE_DISTANCES_MAX_DAYS } = await load('context-intelligence/generation/prompt-composer.js');

const withEnv = (vars, fn) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const ON = { NATIVELY_DATE_DISTANCES: undefined };
const NOW = new Date(2027, 2, 11, 10, 0, 0); // Thursday 11 March 2027, local time
const note = (text, now = NOW) => withEnv(ON, () => dateDistancesNote(now, text));

describe('the count', () => {
  test('past dates, each said once, earliest first; a date ahead is not counted', () => {
    assert.equal(note('Quote dated 12 February 2027. Valid for 30 days. Dinner on Saturday 17 April 2027. Order placed 2 March 2027.'), ' (Worked out in code: 12 February 2027 was 27 days ago; 2 March 2027 was 9 days ago.)');
    assert.equal(note('Dinner on Saturday 17 April 2027. Code freeze 17 March 2027.'), '');
  });
  test('one day is "1 day"; today and tomorrow are not listed', () => {
    assert.equal(note('10 March 2027, 11 March 2027 and 12 March 2027'), ' (Worked out in code: 10 March 2027 was 1 day ago.)');
    assert.equal(note('Signed on 11 March 2027.'), '');
  });
  test('the ways a full date is written: day first, month first, short month, ordinal, ISO', () => {
    for (const written of ['12 February 2027', '12th of February 2027', '12 Feb 2027', '12 Feb. 2027', 'February 12, 2027', 'Feb 12 2027', 'February 12th, 2027', '2027-02-12']) {
      assert.equal(note(`dated ${written}.`), ' (Worked out in code: 12 February 2027 was 27 days ago.)', written);
    }
  });
  test('the same day written twice is one item', () => {
    assert.equal(note('12 February 2027 ... February 12, 2027 ... 2027-02-12'), ' (Worked out in code: 12 February 2027 was 27 days ago.)');
  });
  test('across a leap day and a year end the count is calendar days', () => {
    assert.equal(note('28 February 2028', new Date(2028, 2, 1, 23, 30)), ' (Worked out in code: 28 February 2028 was 2 days ago.)');
    assert.equal(note('28 February 2027', new Date(2027, 2, 1, 0, 5)), ' (Worked out in code: 28 February 2027 was 1 day ago.)');
    assert.equal(note('30 December 2026', new Date(2027, 0, 2, 0, 5)), ' (Worked out in code: 30 December 2026 was 3 days ago.)');
  });
  test('the hour of the day does not move the count', () => {
    for (const h of [0, 9, 23]) assert.equal(note('12 February 2027', new Date(2027, 2, 11, h, 59)), ' (Worked out in code: 12 February 2027 was 27 days ago.)', String(h));
  });
});

describe('what is left out', () => {
  test('a date without a year: it could be this year or the next', () => {
    assert.equal(note('Code freeze 17 March. Release on March 25. Due the 18th.'), '');
  });
  test('a month and year without a day, a bare year, a number that is not a date', () => {
    assert.equal(note('March 2019 to June 2022. Founded in 2027. Version 12.2027. 40 February 2027. Room 2027-13-40.'), '');
  });
  test('a day that does not exist', () => {
    assert.equal(note('31 February 2027 and 31 April 2027'), '');
  });
  test('more than a year ago', () => {
    assert.equal(note('3 May 2029, 11 March 2025, 9 March 2026'), '');
    assert.equal(DATE_DISTANCES_MAX_DAYS, 366);
    assert.equal(note('10 March 2026'), ' (Worked out in code: 10 March 2026 was 366 days ago.)');
  });
  test('the nearest six when there are more', () => {
    const many = Array.from({ length: 10 }, (_, i) => `${1 + i} March 2027`).join(', ');
    const n = note(many);
    assert.equal(DATE_DISTANCES_MAX_ITEMS, 6);
    assert.equal(n.split(';').length, 6);
    assert.ok(n.startsWith(' (Worked out in code: 5 March 2027 was 6 days ago; ') && n.endsWith('10 March 2027 was 1 day ago.)'), n);
  });
  test('nothing to read, and the switch', () => {
    assert.equal(note(''), '');
    assert.equal(note(undefined), '');
    assert.equal(withEnv({ NATIVELY_DATE_DISTANCES: '0' }, () => dateDistancesNote(NOW, 'dated 12 February 2027')), '');
  });
});

describe('in the composed prompt', () => {
  const NOTES = '# Kitchen quote, my notes\n- Quote from Harlan Joinery dated 12 February 2027: total 10,550. Valid for 30 days.';
  const doc = (content) => ({ evidenceId: 'e1', sourceType: 'REFERENCE_FILE', sourceId: 'notes', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'notes.md', content, acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} });
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [doc(NOTES)], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: NOW, ...over,
  });
  test('every mode: it follows the Today sentence, once, in the user message; the system prompt is unchanged', () => withEnv(ON, () => {
    let carried = 0;
    for (const mode of Object.keys(MODE_POLICIES)) {
      const on = compose(mode, 'Is now a good time to go over the kitchen?');
      const off = withEnv({ NATIVELY_DATE_DISTANCES: '0' }, () => compose(mode, 'Is now a good time to go over the kitchen?'));
      if (!off.user.includes('# Today')) { assert.equal(on.user, off.user, `${mode}: no Today section, so no count`); continue; }
      assert.ok(on.user.includes('Read validity dates, deadlines, ages and which version is current against it. (Worked out in code: 12 February 2027 was 27 days ago.)'), mode);
      assert.equal(on.user.split('Worked out in code').length, 2, mode);
      assert.equal(off.user, on.user.replace(' (Worked out in code: 12 February 2027 was 27 days ago.)', ''), mode);
      assert.equal(on.system, off.system, mode);
      carried++;
    }
    assert.equal(carried, Object.keys(MODE_POLICIES).length, 'the notes reach the documents block in every mode');
  }));
  test('a date said in the meeting or typed in the question is not counted: only the documents are read', () => withEnv(ON, () => {
    const p = compose('general', 'Can you do 20 April 2027 instead?', { evidence: [doc('# Notes\n- Budget 10,000.')] });
    assert.ok(p.user.includes('# Today'));
    assert.ok(!p.user.includes('Worked out in code'));
  }));
  test('documents without a full date: the prompt is byte for byte what it is with the switch off', () => withEnv(ON, () => {
    const ev = { evidence: [doc('# Release\n- Code freeze 17 March. Release 25 March.')] };
    const a = compose('team-meet', 'When is code freeze?', ev);
    const b = withEnv({ NATIVELY_DATE_DISTANCES: '0' }, () => compose('team-meet', 'When is code freeze?', ev));
    assert.equal(a.user, b.user);
    assert.ok(a.user.includes('# Today'));
  }));
  test('notes typed into the mode are read too, when the Today section is there', () => withEnv(ON, () => {
    const p = compose('general', 'Is the quote dated 12 February 2027 still in date?', { evidence: [], modeNotes: 'Quote dated 12 February 2027, valid for 30 days.' });
    assert.ok(p.user.includes('(Worked out in code: 12 February 2027 was 27 days ago.)'));
  }));
  test('the Today sentence itself is as it was', () => {
    assert.equal(todayNotice(NOW, 'dated 12 February 2027'), '# Today\nIt is Thursday 11 March 2027 where the user is. Read validity dates, deadlines, ages and which version is current against it.');
  });
});

describe('the source', () => {
  test('one switch, one call site, no control character', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
    assert.equal(src.split("process.env.NATIVELY_DATE_DISTANCES === '0'").length, 2);
    assert.equal(src.split('dateDistancesNote(input.now ?? new Date(), [packed.evidenceBlock, input.modeNotes').length, 2);
    assert.ok(!/\x08/.test(src));
  });
});
