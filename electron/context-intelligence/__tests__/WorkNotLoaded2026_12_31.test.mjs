// Interview modes with nothing loaded about the user's work (2026-12-31, asked for by the owner).
//
// "Have you used Redis?" with no resume was answered "I've worked with Redis as a caching layer". With only a job
// posting loaded, the posting was called the user's "full record", and its requirements came back as their past:
// "the platform work I've done with Terraform and Kubernetes". The code now decides that nothing about their work is
// loaded and puts one line under the question. Reads text and counts: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/WorkNotLoaded2026_12_31.test.mjs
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

const POSTING = '# Job posting: Platform Engineer\n## Requirements\n- 5 years with Terraform and Kubernetes\n- Redis, Python';
const RESUME = '# Jonas Weber\n- Planning analyst, Nordhafen Logistik, 2022 to now. Built the weekly forecast in Excel.\n- Tools: Excel, SQL.';
const file = (id, sourceType, content) => ({
  evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'], documentTitle: `${id}.md`,
  provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true }, isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'],
});
function compose(q, { mode = 'technical-interview', evidence = [], heard = true, ...rest } = {}) {
  const d = decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what-to-answer' : 'manual-chat', modeId: mode, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', ...(heard ? { transcriptQuestion: q } : { manualQuestion: q }) });
  return composer.composePrompt({ decision: d, policy: MODE_POLICIES[mode], evidence, attachedSourceCount: evidence.length, profileSourceCount: 0, heardQuestion: heard, ...rest }).user;
}
const DONE = /Whether the user has done, used or known this before is not stated anywhere/;
const CAN = /This asks whether the user can use or work with something/;
const PAST = /This asks for something out of the user's own past work/;
const WHICH = /This asks which ones the user has worked with or knows best/;
const ANY = new RegExp([DONE, CAN, PAST, WHICH].map((r) => r.source).join('|'));
const OLD = /This asks whether the user has done something\./;
const BOTH = ['looking-for-work', 'technical-interview'];

describe('nothing about the user\'s work is loaded', () => {
  for (const mode of BOTH) {
    for (const q of ['Have you used Redis?', 'Do you know Docker?', 'Are you comfortable with React?', 'What is your experience with Python?', 'How long have you worked with Java?', 'Have you ever led a team?', 'Any gRPC experience?', 'What do you use Redis for?', 'How deep is your Kubernetes experience?', 'How good is your knowledge of SQL?', 'How strong are your React skills?']) {
      test(`${mode}: ${q}`, () => {
        const u = compose(q, { mode });
        assert.match(u, DONE);
        assert.doesNotMatch(u, OLD, 'one instruction, not two');
        assert.doesNotMatch(u, /It asks about the user's own side/, 'the general note says other things about the same question');
        assert.doesNotMatch(u, /Only if this question asks for something only the user knows/);
      });
    }
    for (const q of ['Tell me about a project you are proud of.', 'What did you build in your last role?', 'What was the hardest bug you ever fixed?', 'Give me an example of a conflict you solved.', 'How did you make the export faster?', 'Walk me through your last project.', 'How did you find it?', 'How did you track the bug down?', 'What did you notice first?']) {
      test(`${mode}: past work, ${q}`, () => assert.match(compose(q, { mode }), PAST));
    }
    for (const q of ['Which databases have you worked with?', 'What languages have you used?', 'What is your strongest language?', 'What tools do you use for monitoring?', 'Which framework are you most comfortable with?', "What's your tech stack?"]) {
      test(`${mode}: which ones, ${q}`, () => assert.match(compose(q, { mode }), WHICH));
    }
    test(`${mode}: no level of skill is claimed`, () => assert.match(compose('How is your SQL?', { mode }), /no level \("strong", "solid"\)/));
    test(`${mode}: "can you use" a tool is a yes without a past`, () => {
      const u = compose('Can you use Terraform?', { mode });
      assert.match(u, CAN);
      assert.match(u, /The line says yes/);
    });
  }
  test('looking for work: any other skill is a yes too', () => {
    for (const q of ['Can you operate a forklift?', 'Could you work under pressure?', 'Are you able to handle angry customers?']) assert.match(compose(q, { mode: 'looking-for-work' }), CAN, q);
  });
});

describe('only a job posting is loaded', () => {
  for (const mode of BOTH) {
    test(`${mode}: the posting is the employer's, not the user's record`, () => {
      const u = compose('Have you used Redis?', { mode, evidence: [file('job-posting', 'JOB_DESCRIPTION', POSTING)] });
      assert.match(u, DONE);
      assert.doesNotMatch(u, /full record for this/);
      assert.doesNotMatch(u, /5 years with Terraform/, 'nothing to borrow a past from');
    });
    test(`${mode}: no question about their work carries the posting, every other one does`, () => {
      const evidence = [file('job-posting', 'JOB_DESCRIPTION', POSTING)];
      for (const q of ['Which databases have you worked with?', 'Tell me about a project you are proud of.', 'Can you use Terraform?']) assert.doesNotMatch(compose(q, { mode, evidence }), /5 years with Terraform/, q);
      for (const q of ['What do you know about this role?', 'Why do you want this job?', 'Can you start on Monday?', 'What is Terraform used for?']) assert.match(compose(q, { mode, evidence }), /5 years with Terraform/, q);
      assert.equal(compose('Have you used Redis?', { mode, evidence }), compose('Have you used Redis?', { mode }), 'the same request as with nothing loaded');
    });
    test(`${mode}: a posting filed as an ordinary file, known by its name`, () => {
      assert.match(compose('Have you used Redis?', { mode, evidence: [file('job-description', 'REFERENCE_FILE', POSTING)] }), DONE);
    });
    test(`${mode}: a posting kept in the profile counts the same`, () => {
      const u = compose('Have you used Redis?', { mode, evidence: [{ ...file('jd', 'JOB_DESCRIPTION', POSTING), provenance: 'PROFILE_JOB_DESCRIPTION' }], attachedSourceCount: 0, profileSourceCount: 1 });
      assert.match(u, DONE);
    });
    test(`${mode}: a posting in the profile that this question did not bring up`, () => {
      const u = compose('Have you ever led a team?', { mode, evidence: [], attachedSourceCount: 0, profileSourceCount: 1, profilePostingCount: 1 });
      assert.match(u, DONE);
      assert.doesNotMatch(u, /full record for this/);
    });
  }
});

describe('something about the user is there: nothing changes', () => {
  const same = (name, q, opts) => test(name, () => assert.doesNotMatch(compose(q, opts), ANY));
  for (const mode of BOTH) {
    same(`${mode}: a resume`, 'Have you used Redis?', { mode, evidence: [file('cv', 'RESUME', RESUME)] });
    same(`${mode}: a resume and a posting`, 'Can you use Terraform?', { mode, evidence: [file('cv', 'RESUME', RESUME), file('jd', 'JOB_DESCRIPTION', POSTING)] });
    same(`${mode}: a file this question did not bring up`, 'Have you used Redis?', { mode, evidence: [file('jd', 'JOB_DESCRIPTION', POSTING)], attachedSourceCount: 2 });
    same(`${mode}: the user's own notes`, 'Have you used Redis?', { mode, evidence: [file('notes', 'REFERENCE_FILE', 'I ran Redis for two years at Brightlane.')] });
    same(`${mode}: a resume that was filed as an ordinary file and reads a little like a posting`, 'Have you used Redis?', { mode, evidence: [file('jonas-weber-2026', 'REFERENCE_FILE', '# Jonas Weber\nPlatform engineer, Nordhafen, 2021 to now.\nResponsibilities: Redis, Terraform, on-call. Reports to the CTO.')] });
    same(`${mode}: About you`, 'Have you used Redis?', { mode, userBio: 'Backend developer, 5 years with Go and Redis.' });
    same(`${mode}: a code repository`, 'What did you build in your last role?', { mode, codeRepos: 'repo: billing-service' });
    same(`${mode}: counts that are not known`, 'Have you used Redis?', { mode, attachedSourceCount: undefined, profileSourceCount: undefined });
  }
});

describe('other questions are left alone', () => {
  const same = (q, opts) => test(`${opts.mode ?? 'technical-interview'}: ${q}`, () => assert.doesNotMatch(compose(q, opts), ANY));
  for (const mode of BOTH) {
    for (const q of ['What is Terraform used for?', 'How would you scale a slow database?', 'Tell me about yourself.', 'Walk me through your background.', 'Why did you leave your last job?', 'What are your salary expectations?', 'How have you been?', 'What are your salary and experience expectations?', 'Tell me about your work experience.', 'How did you find us?', 'How did you find out about this job?', 'How did you find the office?', 'How did you hear about us?', 'What did you do at the weekend?', 'Do you know Maria from the platform team?', 'Can you tell me what Redis is?', 'Can you explain how Kafka works?', 'Can you start on Monday?', 'Are you comfortable with relocating?']) same(q, { mode });
  }
  for (const q of ['Can you use a hash map here?', 'Can you use Python for this?', 'Could you use recursion instead?', 'Can you write a function that finds duplicates in a list?', 'Can you sort this in place?']) same(q, {});
  same('Have you worked nights?', { mode: 'looking-for-work' });
  for (const mode of ['general', 'sales', 'team-meet', 'seminar', 'lecture', 'recruiting']) if (MODE_POLICIES[mode]) same('Have you used Redis?', { mode });
  same('Have you used Redis?', { heard: false });
  test('NATIVELY_NO_RECORD_NOTE=0 turns it off', () => {
    process.env.NATIVELY_NO_RECORD_NOTE = '0';
    try { assert.doesNotMatch(compose('Have you used Redis?'), ANY); assert.match(compose('Have you used Redis?'), OLD); } finally { delete process.env.NATIVELY_NO_RECORD_NOTE; }
  });
});
