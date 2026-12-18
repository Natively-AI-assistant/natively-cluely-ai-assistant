// A résumé attached to the mode and handed over whole is the whole record (2026-12-18).
//
// "X is nowhere on the résumé" is decided in code only when the entire résumé is in the prompt. That was known for a
// résumé in the profile ("Document (whole)") and never for one attached to the mode, although a small set of mode
// files is handed over entire and marked so. With a mode résumé the tool question got only the general note, and
// "How is your Python?" was answered "My Python is basic, honestly ... something I'm building up" in 2 of 2 recordings
// and 3 of 6 replays. With the verdict: 6 of 6 "Honestly, I'm not hands-on with Python", what it is, the nearest work.
// Across 27 interview test meetings this changes 18 of 217 requests, each a question about a tool the résumé does
// not name; replayed three times each way, none got worse.
// Reads fields on evidence items: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ModeResumeWholeRecord2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const SWITCH = 'NATIVELY_MODE_RESUME_WHOLE';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
// A made-up person and employer.
const RESUME = '# Jonas Weber\n- Planning analyst, Nordhafen Logistik, 2022 to now. Built the weekly capacity forecast in Excel and Power BI.\n- Tools: Excel, Power BI, SQL (basic).';
const POSTING = '# Planner, Baltic Rail Cargo\n- Tools: SQL, Python, Tableau.';
const item = (id, sourceType, content, extra = {}) => ({
  evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'],
  isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], ...extra,
});
const modeFile = (id, sourceType, content, whole = true) => item(id, sourceType, content, { documentTitle: `${id}.md`, provenance: 'MODE_REFERENCE_FILE', metadata: whole ? { wholeDocument: true } : {} });
function compose(q, modeId, evidence, profileSourceCount = 0) {
  const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
  return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: evidence.length, profileSourceCount, heardQuestion: true }).user;
}
const ABSENT = /\(Checked for you: (\w+) is nowhere in the user's record above, so they have not used it\./;

describe('a résumé attached to the mode, handed over whole', () => {
  test('a tool it does not name: the code says so', () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      for (const [q, tool] of [['How is your Python?', 'Python'], ['Have you used Tableau?', 'Tableau']]) {
        const ev = [modeFile('resume', 'RESUME', RESUME), modeFile('posting', 'JOB_DESCRIPTION', POSTING)];
        assert.equal(compose(q, mode, ev).match(ABSENT)?.[1], tool, `${mode}: ${q}`);
        assert.doesNotMatch(off(() => compose(q, mode, ev)), ABSENT, `off, ${mode}: ${q}`);
      }
    }
  });
  test('a tool it does name is not called absent', () => {
    const ev = [modeFile('resume', 'RESUME', RESUME)];
    const user = compose('Have you used Excel?', 'looking-for-work', ev);
    assert.doesNotMatch(user, ABSENT);
    assert.match(user, /Checked for you: the user's record above names Excel here/);
  });
});

describe('when the whole record is not known to be in the prompt, nothing is called absent', () => {
  test('the profile holds documents too: one of them may be a résumé that was not retrieved this turn', () => {
    const ev = [modeFile('resume', 'RESUME', RESUME), modeFile('posting', 'JOB_DESCRIPTION', POSTING)];
    assert.doesNotMatch(compose('How is your Python?', 'looking-for-work', ev, 1), ABSENT);
    assert.doesNotMatch(compose('Have you used Tableau?', 'technical-interview', ev, 2), ABSENT);
  });
  test('the mode résumé came as passages', () => {
    const ev = [modeFile('resume-a', 'RESUME', RESUME.split('\n').slice(0, 2).join('\n'), false), modeFile('resume-b', 'RESUME', RESUME.split('\n')[2], false)];
    assert.doesNotMatch(compose('How is your Python?', 'looking-for-work', ev), ABSENT);
  });
  test('one of two résumé files came as a passage', () => {
    const ev = [modeFile('resume', 'RESUME', RESUME), modeFile('older', 'RESUME', '# Jonas Weber, earlier roles\n- Dispatcher, 2019 to 2022.', false)];
    assert.doesNotMatch(compose('How is your Python?', 'looking-for-work', ev), ABSENT);
  });
  test('a résumé item that is not a mode file and not the whole profile document', () => {
    const ev = [item('r0', 'RESUME', RESUME, { documentTitle: 'resume.pdf', metadata: { wholeDocument: true } })];
    assert.doesNotMatch(compose('How is your Python?', 'looking-for-work', ev), ABSENT);
  });
  test('modes where the résumé is not the user\'s full record', () => {
    for (const mode of ['recruiting', 'sales', 'general']) {
      assert.doesNotMatch(compose('How is your Python?', mode, [modeFile('resume', 'RESUME', RESUME)]), ABSENT, mode);
    }
  });
});
