// In Looking for work and Technical Interview with a résumé, a heard "have you used X?" is answered right by the
// answer itself and is not sent to the claim verifier (2026-11-29, owner's decision).
//
// History: live with a résumé (deepseek-flash via the Natively key) answers said "I haven't used Kafka" for nearly
// every tool the résumé does not name and once "Yes, I've worked with Jest" with Jest nowhere in it, so the verifier
// ran on that question shape from 2026-11-26, from 2026-11-27 only on an unbacked "yes". The verdict is now decided
// in code and handed to the answer (ToolVerdictNotice2026_11_29), so the verifier's trigger is removed. What the
// verifier is told in these modes is still covered here: it runs under NATIVELY_CLAIM_VERIFIER_INTERVIEW=1.
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ClaimVerifierInterviewExperience2026_11_26.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptVerifiedAnswer, claimVerifierKind, claimVerifierSystemPrompt } from '../../../dist-electron/electron/llm/claimVerifier.js';
import { experienceThing, isExperienceQuestion, isToolExperienceQuestion, toolRecordVerdict } from '../../../dist-electron/electron/llm/experienceQuestion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPOSER = fs.readFileSync(path.join(HERE, '..', '..', 'context-intelligence', 'generation', 'prompt-composer.ts'), 'utf8');
const INTERVIEW = ['looking-for-work', 'technical-interview'];
const LIVE = [
  'Have you used Docker?', "What's your experience with AWS Lambda?", 'How comfortable are you with Kafka?',
  'Do you know MongoDB?', 'Are you familiar with Kubernetes?', 'Have you worked with Terraform?',
  'Tell me about your experience with Go.', 'Have you ever deployed anything with PostgreSQL?',
];

describe('the gate', () => {
  // 2026-11-29, owner's decision: no checker on these questions. The answer prompt carries the verdict decided in code
  // (ToolVerdictNotice2026_11_29), live 39 of 39 answers were right as drafted, and the pass was called 0 times.
  const kind = (mode, q, draft, extra = {}) => claimVerifierKind({ modeId: mode, question: q, draft, surface: 'spoken', noDocuments: false, ...extra });
  test('the comparison switch is unset for this suite', () => assert.equal(process.env.NATIVELY_CLAIM_VERIFIER_INTERVIEW, undefined));
  test('a "have you used X?" answer is never checked with a résumé loaded, whatever it says', () => {
    for (const mode of INTERVIEW) for (const [q, draft] of [
      ['Have you used Jest for testing?', "Yes, I've worked with Jest on most of my Node projects."],
      ['How comfortable are you with Kafka?', "I'm comfortable with Kafka, mostly consumer groups."],
      ['We use AWS Lambda for everything. Have you worked with it?', "Yes, I've used it for a few event handlers."],
      ['Do you know Terraform?', 'Yes, Terraform is how I set up most of my infrastructure.'],
      ['Have you used Kafka?', "I haven't worked with Kafka directly. It's a log-based broker; my closest work is Redis queues."],
      ['Have you used Redis?', 'Yes, Redis was the caching layer in ShopCache.'],
      ['Have you used Docker?', "Yes, I've used Docker for every service I deploy."],
    ]) for (const surface of ['spoken', 'typed', undefined]) assert.equal(kind(mode, q, draft, { surface }), null, `${mode} ${surface}: ${q}`);
  });
  test('every other interview question keeps the one-pass decision too', () => {
    for (const mode of INTERVIEW) for (const q of [
      'Tell me about a time you debugged a production outage.', 'What is your biggest weakness?', 'Design a rate limiter.',
      'How would you find a cycle in a linked list?', 'Where do you see yourself in five years?', 'Do you know what time it is?',
      'Tell me about your experience with difficult stakeholders.', 'Have you managed people?', 'Have you led a team?',
      "What's your experience with agile?", 'Have you dealt with a production outage?', 'Have you worked with remote teams?', 'Do you know each other?',
    ]) assert.equal(kind(mode, q, "Yes, I've done that a lot."), null, `${mode}: ${q}`);
  });
  test('the engine no longer hands the gate the material', () => {
    const engine = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
    assert.match(engine, /cv\.claimVerifierKind\(\{ modeId: opts\.modeId, question: opts\.question, draft: opts\.answer, surface: 'spoken', noDocuments \}\)/);
    assert.match(engine, /allowDenial: cv\.FULL_RECORD_MODES\.has\(opts\.modeId\) && !noDocuments,/);
  });
});

describe('what the pass is told', () => {
  for (const mode of INTERVIEW) {
    test(`${mode}: the résumé is the full record, an unsupported yes becomes "I haven't" plus the general idea`, () => {
      const sys = claimVerifierSystemPrompt(mode, 'spoken');
      assert.match(sys, /and a "yes", "I have" or "I've used it" to whether they have done or used something, and the project, employer or piece of work they used it in when the material does not put it there, since a tool the material only lists among skills was used, but in no named project;/);
      assert.doesNotMatch(sys, /as much a "no", "I haven't"/);
      assert.match(sys, /and so is "I haven't worked with it" about something the material does not show, since the material is their full record;/);
      assert.match(sys, /For whether they have done, used or worked with something the material does not show: one short plain clause that they have not worked with it directly, then the general idea of what it is for and how it is used, and the closest experience the material does show/);
      assert.match(sys, /For something the material lists only among skills: that they use it and what it is for, with no project, employer or closest work named for it/);
      assert.match(sys, /5\. Never add a promise to confirm/);
    });
  }
  test('with no document loaded there is no full record: the own-record rules apply', () => {
    for (const mode of INTERVIEW) {
      const sys = claimVerifierSystemPrompt(mode, 'spoken', { noDocuments: true });
      assert.match(sys, /and as much a "no", "I haven't", "not yet", "not hands-on" or "isn't something I've used" about it/);
      assert.doesNotMatch(sys, /since the material is their full record/);
    }
  });
  test('general keeps the earlier own-record rules', () => {
    const sys = claimVerifierSystemPrompt('general', 'spoken');
    assert.match(sys, /and as much a "no", "I haven't", "not yet", "not hands-on" or "isn't something I've used" about it, since a record that does not name something does not show they never did it;/);
    assert.match(sys, /"that isn't in what I have"\), which is the honest answer when the asked thing is absent, but not one about their own record \("I haven't used it" is \[past\]\);/);
  });
  test('the rewrite may say "I haven\'t" in these modes only', () => {
    const args = { original: "Yes, I've worked with Jest on most of my Node projects.", material: 'resume', question: 'Have you used Jest?',
      edited: 'UNSUPPORTED: "Yes, I\'ve worked with Jest" [past]\nCONFLICT: none\n---\nI haven\'t worked with Jest directly. It is a JavaScript test runner with built-in mocking, and my closest experience is testing Node services.' };
    assert.equal(acceptVerifiedAnswer({ ...args, allowDenial: true }).reason, 'edited');
    assert.equal(acceptVerifiedAnswer(args).reason, 'denial_introduced');
  });
});

describe('the tool a question asks about', () => {
  test('named in the question, or pointed back to', () => {
    for (const [q, thing] of [
      ['Have you used Jest for testing?', 'Jest'], ['What is your experience with AWS Lambda?', 'AWS Lambda'], ['Do you know MongoDB?', 'MongoDB'],
      ['Have you used the AWS console?', 'AWS console'], ['We run Kafka heavily here. Have you used it?', 'Kafka'], ['Are you familiar with Node.js?', 'Node.js'],
    ]) assert.equal(experienceThing(q), thing, q);
  });
  test('the material is matched by whole words', () => {
    // "Google" is not Go: never "used". Nor is it surely missing with a longer word that starts the same next to it,
    // so the code gives no verdict there (2026-11-30); with nothing close it is a plain "not in the record".
    assert.equal(toolRecordVerdict('Have you used Go?', 'Built a Google Maps integration'), null);
    assert.equal(toolRecordVerdict('Have you used Jest?', 'Built a Google Maps integration').verdict, 'absent');
    assert.equal(toolRecordVerdict('Have you used Go?', 'Languages: Go, Rust, Python').verdict, 'listed');
  });
});

describe('one question pattern for the notice and the gate', () => {
  test('the composer takes it from the shared module', () => {
    // 2026-12-18: through isExperienceQuestion, which also reads "How is your Python?" (HowIsYourTool2026_12_18).
    assert.match(COMPOSER, /import \{[^}]*\bisExperienceQuestion\b[^}]*\} from '\.\.\/\.\.\/llm\/experienceQuestion';/);
    // In the modes it was measured in; the rest keep the pattern they had (2026-11-30).
    assert.match(COMPOSER, /WIDE_EXPERIENCE_MODES\.has\(modeId\) \? isExperienceQuestion\(q\) : LEGACY_PERSONAL_EXPERIENCE_RE\.test\(q\)/);
  });
  test('the tool test takes the thing asked about, whatever the wording', () => {
    for (const q of [...LIVE, 'Have you used the AWS console?', 'Do you use C#?', 'Have you used Java with Spring Boot?', 'Okay, great. So have you used Redis?', 'We run Kafka heavily here. Have you used it?']) {
      assert.ok(isToolExperienceQuestion(q), q);
    }
    for (const q of ['Have you managed people?', 'Tell me about your experience with your last team.', 'How do you handle pressure?']) assert.ok(!isToolExperienceQuestion(q), q);
  });
  test('the live wordings match, the ordinary ones do not', () => {
    for (const q of LIVE) assert.ok(isExperienceQuestion(q), q);
    for (const q of ['Do you know if they replied?', 'How does Kafka partition a topic?', 'What is the time complexity of a heap push?']) assert.ok(!isExperienceQuestion(q), q);
  });
});
