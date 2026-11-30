// The claim verifier never turns an answer into "I'll confirm and come back to you" (2026-11-26).
//
// Live in General with a résumé and GitHub repositories loaded (deepseek-flash via the Natively key), every deferral
// in 180 answers came from this pass, none from the answer: "Are you familiar with Kubernetes?" became "I'd want to
// confirm where I actually stand on hands-on Kubernetes before I give you a straight answer", and "Where do you see
// yourself in five years?" gained "I'll confirm my answer on that and come back to you" ahead of an answer that stood.
// Rule 4 of the pass sent every removed preference to a deferral. These tests pin the rail that drops a deferral an
// edit brings in, the questions that keep one (a figure, a date, availability), and the rule text. String work only:
// no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ClaimVerifierNoDeferral2026_11_26.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  acceptVerifiedAnswer, claimVerifierSystemPrompt, runClaimVerifier, DEFERRAL_RE, LOGISTICS_QUESTION_RE, YES_NO_META_RE, OFFER_ONLY_RE,
} from '../../../dist-electron/electron/llm/claimVerifier.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
const IPC = fs.readFileSync(path.join(HERE, '..', '..', 'ipcHandlers.ts'), 'utf8');
const edit = (reply) => `UNSUPPORTED: "x" [self]\nCONFLICT: none\n---\n${reply}`;

describe('an edit that brings in a deferral', () => {
  const FIVE = 'In five years I want to be leading a small backend team, still close to the code, and owning how our services are designed.';
  test('loses the deferral sentence when the rest still answers (the live five-year edit)', () => {
    const v = acceptVerifiedAnswer({
      original: FIVE, material: 'resume', question: 'Where do you see yourself in five years?',
      edited: edit('I\'ll confirm my answer on that and come back to you. What I can say is that I care about backend and API work where the design holds up as systems grow.'),
    });
    assert.equal(v.accepted, true);
    assert.doesNotMatch(v.text, /confirm|come back/);
    assert.match(v.text, /^What I can say is that I care about backend and API work/);
  });
  test('keeps the answer as written when the deferral is all that is left (the live Kubernetes edit)', () => {
    const original = 'Yes, I\'ve run services on Kubernetes, mostly deployments behind an ingress with autoscaling on CPU.';
    const v = acceptVerifiedAnswer({
      original, material: 'resume', question: 'Are you familiar with Kubernetes?',
      edited: edit('I\'d want to confirm where I actually stand on hands-on Kubernetes before I give you a straight answer, so let me be careful there.'),
    });
    assert.equal(v.reason, 'deferral_introduced');
    assert.equal(v.text, original);
  });
  test('every live wording counts as a deferral', () => {
    for (const s of [
      'I\'ll confirm my answer on that and come back to you.',
      'I\'d want to confirm where I actually stand on hands-on AWS Lambda before I give you a straight answer.',
      'I\'d confirm the specifics of how my past teams ran it before going into detail.',
      'I\'d want to confirm the specifics of my past team sizes and scope before going further.',
      'Beyond that, let me confirm where I stand and come back to you on it.',
      'Let me confirm what else I can point to and come back to you.',
    ]) assert.match(s, DEFERRAL_RE, s);
    for (const s of [
      'I confirm impact and scope first, then stabilize before hunting root cause.',
      'Every request gets authenticated, so the server knows who is calling.',
      'The reset route decodes that token to identify the user.',
      'I\'d first check the pool metrics, then raise the limit or find the leak.', // live: an action, not a deferral
      'I\'d check the logs for the failing request before touching the config.',
    ]) assert.doesNotMatch(s, DEFERRAL_RE, s);
    for (const s of ['Let me check that and come back to you.', 'I\'ll check on it and get back to you after this.', 'I\'d want to check where I stand first.']) {
      assert.match(s, DEFERRAL_RE, s);
    }
  });
  test('a question a deferral answers keeps it: a figure, a date, availability, pay', () => {
    for (const q of [
      'What are your salary expectations?', 'When can you start?', 'How many engineers were on your team?',
      'Are you open to relocating?', 'What\'s your notice period?', 'Would you be okay with three days in the office?',
    ]) {
      assert.match(q, LOGISTICS_QUESTION_RE, q);
      const v = acceptVerifiedAnswer({
        original: 'Around ninety thousand, and I can start in two weeks.', material: 'resume', question: q,
        edited: edit('I\'ll confirm that and come back to you after this, but I\'m flexible on the details.'),
      });
      assert.equal(v.reason, 'edited', q);
      assert.match(v.text, /come back to you/, q);
    }
    for (const q of [
      'Where do you see yourself in five years?', 'Have you used Docker?', 'What is your biggest strength?',
      'Tell me about a time when you had a conflict with a teammate.', 'In Microblog, how did you handle rate limiting?',
      'What experience do you have with leadership?', 'Are you familiar with Kubernetes?',
    ]) assert.doesNotMatch(q, LOGISTICS_QUESTION_RE, q);
  });
  test('a deferral the answer itself made is the answer\'s, not the edit\'s: left alone', () => {
    const original = 'I\'ll confirm the exact rollout date with the team and come back to you, but the plan is to ship in phases.';
    const v = acceptVerifiedAnswer({
      original, material: 'notes', question: 'What is the plan for the rollout?',
      edited: edit('I\'ll confirm the rollout date with the team and come back to you, and the plan is to ship in phases.'),
    });
    assert.equal(v.reason, 'edited');
  });
  test('a new deferral goes even when the answer deferred elsewhere (the live agile edit, 56 -> 69 words)', () => {
    const original = 'I like agile done in short iterations, each piece small enough to finish. I\'d want to confirm what cadence your team runs before going further.';
    const v = acceptVerifiedAnswer({
      original, material: 'resume', question: 'What\'s your experience with agile?',
      edited: edit('I like agile done in short iterations, with the work broken down and prioritised together, and each piece kept small enough to actually finish. The parts that matter most are regular check-ins so drift shows up early. I\'d confirm the exact cadence and tools that are in use before going into detail on those.'),
    });
    assert.equal(v.reason, 'edited');
    assert.doesNotMatch(v.text, /confirm/);
    assert.match(v.text, /drift shows up early\.$/);
  });
  test('without the question the rail does not run (older callers, existing tests)', () => {
    const v = acceptVerifiedAnswer({ original: FIVE, material: 'resume', edited: edit('I\'ll confirm my answer on that and come back to you, though backend work is where I want to grow.') });
    assert.equal(v.reason, 'edited');
  });
});

describe('an edit never talks about the answer instead of giving it', () => {
  // Live 2026-11-26, the first run of rule 4: 28 of 30 "have you used X?" answers in one General meeting said
  // "...rather than just say yes or no", the edits first and then answers copying them from the conversation.
  test('"rather than just say yes or no" is cut from an edit that brings it in', () => {
    const v = acceptVerifiedAnswer({
      original: 'Yes, Docker is part of how I run things, containers for build and deploy.', material: 'resume', question: 'Have you used Docker?',
      edited: edit('Docker keeps environments consistent from a laptop to the server, and I set up a multi-stage build so the image stays small, rather than just say yes or no.'),
    });
    assert.equal(v.reason, 'edited');
    assert.equal(v.text, 'Docker keeps environments consistent from a laptop to the server, and I set up a multi-stage build so the image stays small.');
  });
  test('the wordings seen live, and none that answer', () => {
    for (const s of ['and I\'d talk through how I set that up rather than just say yes or no.', 'rather than giving you a yes or no', 'rather than saying yes.']) {
      assert.match(s, YES_NO_META_RE, s);
    }
    for (const s of [
      'I\'d use cursors rather than offsets.', 'Prefer composition rather than inheritance here.',
      'I push back on scope rather than saying no to the client.', 'I\'d negotiate the date rather than say no outright.',
    ]) assert.doesNotMatch(s, YES_NO_META_RE, s);
  });
  test('a dropped deferral keeps the reply\'s paragraphs and list lines', () => {
    const v = acceptVerifiedAnswer({
      original: 'First we split it. Then we ship.', material: 'resume', question: 'How do you plan work?',
      edited: edit('Two parts.\n\nFirst we split it. I\'ll confirm the details and come back to you.\n\n- Then we ship.'),
    });
    assert.equal(v.text, 'Two parts.\n\nFirst we split it.\n\n- Then we ship.');
  });
  test('the pass is told to say the substance, not to talk about the answer', () => {
    const sys = claimVerifierSystemPrompt('general');
    assert.match(sys, /its substance said directly in their voice, what it is for, how they set it up or work with it, and where it gets hard/);
    assert.match(sys, /no words about the answer itself \("rather than just say yes or no", "I'd talk through", "I'd walk through how I set it up"/);
  });
});

describe('an offer to walk through it is not an answer to "have you used X?"', () => {
  // Live 2026-11-27, Looking for work, 1 of 16 tool answers.
  const DOCKER = 'Docker is one of those tools where the value is all in the details: a layer order that keeps rebuilds quick, a small base image, and an environment that behaves the same locally as it does on the box you deploy to.';
  test('the live sentence goes, the answer stays', () => {
    const v = acceptVerifiedAnswer({
      original: 'Yes, Docker is part of how I ship services.', material: 'resume', question: 'Have you used Docker?',
      edited: edit(`${DOCKER} I'd walk through how I structure a Dockerfile and where it usually gets painful.`),
    });
    assert.equal(v.reason, 'edited');
    assert.equal(v.text, DOCKER);
  });
  test('the answer\'s own offer goes too, when the pass left the rest as written', () => {
    const original = `${DOCKER} I'd talk through how I set it up if that helps.`;
    const v = acceptVerifiedAnswer({ original, material: 'resume', question: 'Have you used Docker?', edited: edit(original) });
    assert.equal(v.changed, true);
    assert.equal(v.text, DOCKER);
  });
  test('kept when it is all there is, and on any other question', () => {
    const only = "I'd walk you through how I set up the Docker builds and where they get slow.";
    assert.match(acceptVerifiedAnswer({ original: 'Yes.', material: 'resume', question: 'Have you used Docker?', edited: edit(only) }).text, /walk you through/);
    for (const question of ['How would you design a rate limiter?', 'Have you managed people?', undefined]) {
      const v = acceptVerifiedAnswer({ original: 'x', material: 'resume', question, edited: edit(`${DOCKER} I'd walk through how I structure a Dockerfile.`) });
      assert.match(v.text, /walk through how I structure/, String(question));
    }
  });
  test('only a whole sentence that offers, never one that answers', () => {
    for (const s of ["I'd walk through how I structure a Dockerfile and where it usually gets painful.", "Happy to talk through how I set that up.", "I can walk you through my setup."]) {
      assert.match(s, OFFER_ONLY_RE, s);
    }
    for (const s of [
      "I'd walk through the request path first, then check the logs.", "I'd walk through how the request flows: gateway, limiter, then the store.",
      "I'd take the slow query and walk through its plan.", "Then I'd walk through how each consumer group commits offsets, then rebalances.",
    ]) assert.doesNotMatch(s, OFFER_ONLY_RE, s);
  });
});

describe('the pass is told what to write instead of a deferral', () => {
  const sys = claimVerifierSystemPrompt('general');
  test('rule 4: experience gets its substance, a goal gets the user\'s view now, only logistics defer', () => {
    assert.match(sys, /never put a promise to confirm, check or come back in place of an answer/);
    assert.match(sys, /For whether they have done, used or worked with something: its substance said directly in their voice/);
    assert.match(sys, /For a goal, a plan, a strength, a weakness or how they work: what they aim for or how they approach it/);
    assert.match(sys, /Only for a willingness, their availability, a date or a figure: one short sentence/);
    assert.match(sys, /5\. Never add a promise to confirm, check or come back to a reply that still answers what was asked\./);
  });
  test('an unsupported "yes" to "have you used X?" is a claim to list', () => {
    assert.match(sys, /and a "yes", "I have" or "I've used it" to whether they have done or used something, and as much a "no"/);
  });
  test('General and both interview modes get these rules, spoken', () => {
    for (const m of ['general', 'looking-for-work', 'technical-interview']) {
      assert.match(claimVerifierSystemPrompt(m), /5\. Never add a promise to confirm/, m);
    }
  });
  test('every other mode, and any typed reply, keeps the earlier rules word for word', () => {
    // In Sales and Call Center a confirm-and-come-back is still the right edit of an invented capability or policy.
    const old = '4. If removing the listed phrases leaves what was asked without an answer, do not hand the question back to the other person. For a preference, a willingness or their availability: one short sentence, in their own voice, that they will confirm it and come back on it, with a day if the draft implied one.';
    for (const [m, surface] of [['sales', 'spoken'], ['call-center', 'spoken'], ['team-meet', 'spoken'], ['seminar', 'spoken'], ['recruiting', 'spoken'], ['general', 'typed'], ['sales', 'typed']]) {
      const sys = claimVerifierSystemPrompt(m, surface, { noDocuments: true });
      assert.ok(sys.includes(old), `${m} ${surface}`);
      assert.doesNotMatch(sys, /5\. Never add a promise to confirm|never put a promise to confirm|"I haven't", "not yet", "not hands-on"/, `${m} ${surface}`);
    }
    assert.match(claimVerifierSystemPrompt('call-center', 'spoken', { noDocuments: true }), /say you will check how that is handled/);
  });
});

describe('which callers pass the question', () => {
  test('the spoken pass passes it in General and the interview modes only; the typed pass never', () => {
    assert.match(ENGINE, /question: cv\.OWN_RECORD_MODES\.has\(opts\.modeId\) \? opts\.question : undefined,/);
    assert.doesNotMatch(IPC, /observe: secondaryStreamObserver\('verification'\),\s*question:/);
  });
  test('runClaimVerifier hands it to the rail', async () => {
    const run = await runClaimVerifier({
      answer: 'In five years I want to be leading a small backend team and owning how our services are designed.',
      material: 'resume', budgetMs: 2000, question: 'Where do you see yourself in five years?',
      startStream: async function* () { yield edit('I\'ll confirm my answer on that and come back to you. Backend and API design is where I want to keep growing.'); },
    });
    assert.equal(run.changed, true);
    assert.equal(run.text, 'Backend and API design is where I want to keep growing.');
  });
});
