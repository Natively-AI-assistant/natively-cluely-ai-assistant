// A place only as the documents give it (2026-12-19).
//
// A job interview; the résumé says "Diploma in Hotel Management, Instituto Andino de Turismo, 2014", no town. "Where
// did you study?" was answered "at the Instituto Andino de Turismo in Lima" in 3 of 4 recordings and "in Peru" in the
// fourth: the town came from her current job. One line under the question in the two interview modes. Replayed on
// that question: the school given a town 12 of 12 without the line, 0 of 12 with it; the places the résumé does give
// ("Hotel Quilla Mar in Lima", "Hotel Tres Ventanas in Cusco") are still said.
//
// NATIVELY_PLACE_AS_WRITTEN=0 turns it off. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, placeAsWrittenNote, PLACE_AS_WRITTEN_NOTE } = await load('context-intelligence/generation/prompt-composer.js');

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_PLACE_AS_WRITTEN: undefined };
const OFF = { NATIVELY_PLACE_AS_WRITTEN: '0' };
const ALL_MODES = ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar'];

describe('the note', () => {
  test('the two interview modes, a spoken question, the user\'s documents there', () => withEnv(ON, () => {
    for (const modeId of ['looking-for-work', 'technical-interview']) assert.equal(placeAsWrittenNote({ modeId, heard: true, ownMaterial: 'Diploma, Instituto Andino de Turismo, 2014' }), PLACE_AS_WRITTEN_NOTE);
  }));
  test('no other mode', () => withEnv(ON, () => {
    for (const modeId of ALL_MODES.filter((m) => m !== 'looking-for-work' && m !== 'technical-interview')) assert.equal(placeAsWrittenNote({ modeId, heard: true, ownMaterial: 'notes' }), '', modeId);
    assert.equal(placeAsWrittenNote({ modeId: undefined, heard: true, ownMaterial: 'notes' }), '');
  }));
  test('not on a typed question, and not without documents ("the documents above" would point at nothing)', () => withEnv(ON, () => {
    assert.equal(placeAsWrittenNote({ modeId: 'looking-for-work', heard: false, ownMaterial: 'résumé' }), '');
    assert.equal(placeAsWrittenNote({ modeId: 'looking-for-work', heard: true, ownMaterial: '' }), '');
    assert.equal(placeAsWrittenNote({ modeId: 'looking-for-work', heard: true, ownMaterial: '  \n ' }), '');
  }));
  test('the switch', () => withEnv(OFF, () => {
    assert.equal(placeAsWrittenNote({ modeId: 'looking-for-work', heard: true, ownMaterial: 'résumé' }), '');
  }));
  test('what it says: a place only where the documents give one; no example place, no quoted sentence', () => {
    assert.match(PLACE_AS_WRITTEN_NOTE, /^\n\(A town or country goes with a school or an employer only where the documents above give one for it\. Where they give none, name it without a place\.\)$/);
    assert.ok(!/Lima|Cusco|"/.test(PLACE_AS_WRITTEN_NOTE));
  });
});

describe('in the composed prompt', () => {
  const RESUME = '# Valeria Ortega, front office manager\n- 2021 to now: Front Office Manager, Hotel Quilla Mar, Lima (186 rooms).\n- Diploma in Hotel Management, Instituto Andino de Turismo, 2014.';
  const item = (sourceType, content) => ({ evidenceId: 'e1', sourceType, sourceId: 'resume', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'resume.md', content, acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} });
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['resume.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [item('RESUME', RESUME)], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: new Date(2027, 2, 11, 10, 0), ...over,
  });
  const count = (p) => p.user.split(PLACE_AS_WRITTEN_NOTE).length - 1;
  test('the interview modes carry it once, under the question, before the presentation instruction; no other mode does', () => withEnv(ON, () => {
    let carried = 0;
    for (const modeId of ALL_MODES) {
      const p = compose(modeId, 'Where did you study?');
      const want = modeId === 'looking-for-work' || modeId === 'technical-interview' ? 1 : 0;
      assert.equal(count(p), want, modeId);
      assert.ok(!p.system.includes('A town or country goes with'), modeId);
      if (want) {
        carried++;
        const at = p.user.indexOf(PLACE_AS_WRITTEN_NOTE);
        assert.ok(at > p.user.indexOf('# Question\nWhere did you study?'), modeId);
        const after = p.user.slice(at + PLACE_AS_WRITTEN_NOTE.length);
        assert.ok(after === '' || after.startsWith('\n\n'), `${modeId}: ${JSON.stringify(after.slice(0, 40))}`);
      }
    }
    assert.equal(carried, 2);
  }));
  test('switched off, the prompt is the one from before, to the byte', () => {
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      const on = withEnv(ON, () => compose(modeId, 'Where did you study?'));
      const off = withEnv(OFF, () => compose(modeId, 'Where did you study?'));
      assert.equal(on.user.replace(PLACE_AS_WRITTEN_NOTE, ''), off.user, modeId);
      assert.equal(on.system, off.system, modeId);
    }
  });
  test('a typed question does not carry it', () => withEnv(ON, () => {
    assert.equal(count(compose('looking-for-work', 'where did I study', { heardQuestion: false, typedByUser: true, conversationSummary: '' })), 0);
  }));
  test('no documents: not there', () => withEnv(ON, () => {
    assert.equal(count(compose('looking-for-work', 'Where did you study?', { evidence: [] })), 0);
  }));
});

describe('the source', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('one switch, one call site', () => {
    assert.equal(src.split("process.env.NATIVELY_PLACE_AS_WRITTEN === '0'").length, 2);
    assert.equal(src.split('placeAsWrittenNote({').length, 2);
    assert.ok(!src.includes('\x08'));
  });
});
