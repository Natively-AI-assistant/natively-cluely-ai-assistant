// "Have you used X?": every live wording gets the experience notice (2026-11-26), and in Looking for work and
// Technical Interview a loaded résumé is the full record, so a tool it does not show is answered "I haven't worked
// with it" plus the general idea (owner's decision 2026-11-27, replacing the 2026-11-26 "never say I haven't").
//
// Live in Looking for work and Technical Interview with a résumé loaded (deepseek-flash via the Natively key), tools the
// résumé does not name came back denied: "Have you used Django?" -> "I haven't built with Django", "Do you know
// Airflow?" -> "No, I haven't used Airflow", 25 of 26 in one run. The experience notice said "do not say they have or
// have not", but its "not a full list" line was only for the user's own notes, and it never fired on "what's your
// experience with X", "how comfortable are you with X" or "do you know X". String work only: no platform branches,
// same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ExperienceNoDenial2026_11_26.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { personalCommitmentNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';
import { pronounExperienceSubject } from '../../../dist-electron/electron/llm/experienceQuestion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const MODES = ['looking-for-work', 'technical-interview', 'general'];

describe('every live wording of "have you used X?" gets the experience notice', () => {
  for (const q of [
    'Have you used Docker?', 'Are you familiar with Kubernetes?', "What's your experience with AWS Lambda?",
    'Have you worked with Terraform?', 'How comfortable are you with Kafka?', 'Do you know MongoDB?',
    'Have you ever deployed anything with PostgreSQL?', 'Tell me about your experience with Go.',
    'Do you know Apache Spark?', 'Do you use Node.js?', 'How familiar are you with C#?',
    // Live 2026-11-27: "Are you comfortable with Docker?" got no notice and no closing cleanup.
    'Are you comfortable with Docker?', 'Are you good with SQL?', 'Are you strong in Python?',
  ]) {
    test(q, () => {
      for (const m of MODES) {
        // "Are you comfortable with X?" reads as a tool question only in the two interview modes. In General it keeps
        // the preference notice, which is what stops the answer committing the user (review 2026-11-30).
        const n = personalCommitmentNotice(q, m, true);
        if (m === 'general' && /asks for the user's own preference, commitment or reason/.test(n)) {
          assert.match(q, /^Are you comfortable with /, `${m}: ${q}`);
          continue;
        }
        assert.match(n, /asks whether the user has done something/, `${m}: ${q}`);
      }
    });
  }
});

test('"are you comfortable with relocating?" keeps the preference notice', () => {
  for (const q of ['Are you comfortable with relocating?', 'Are you comfortable with working weekends?', 'Are you comfortable with the salary range?']) {
    assert.match(personalCommitmentNotice(q, 'looking-for-work', true), /asks for the user's own preference, commitment or reason/, q);
  }
});

describe('"do you know ..." that is not about a tool is left alone', () => {
  for (const q of [
    'Do you know what time it is?', 'Do you know how the cache invalidates?', 'Do you know if they replied?',
    'Do you know anyone on the platform team?', 'Do you know about the outage?', 'Do you know it yet?',
    'Are you comfortable with relocating?', 'Are you comfortable with working weekends?', 'Are you comfortable with the salary range?',
    'Are you good at public speaking?', 'Are you comfortable with ambiguity?',
  ]) {
    test(q, () => assert.doesNotMatch(personalCommitmentNotice(q, 'technical-interview', true), /asks whether the user has done something/));
  }
});

describe('"...Kafka. Have you used it?" names the "it" (live 2026-11-27: answered "I\'ve used Docker" first, after a Docker question)', () => {
  test('the tool the question named is the "it"', () => {
    for (const [q, subject] of [
      ['Our pipeline runs on Kafka. Have you used it?', 'Kafka'], ['We run Kafka heavily here. Have you used it?', 'Kafka'],
      ['We use AWS Lambda for everything. Have you worked with it?', 'AWS Lambda'], ['The frontend is Node.js. Are you familiar with it?', 'Node.js'],
      ['So we moved to Apache Spark last year. Have you used that?', 'Apache Spark'],
    ]) {
      assert.deepEqual(pronounExperienceSubject(q), { pronoun: q.match(/\b(it|that)\?$/)[1], subject }, q);
      assert.ok(personalCommitmentNotice(q, 'technical-interview', true).includes(`Here "${q.match(/\b(it|that)\?$/)[1]}" is ${subject}: answer about ${subject}, not about something an earlier question asked about.`), q);
    }
  });
  test('nothing named, or no pronoun: no extra line', () => {
    for (const q of ['Have you used it?', 'we run kafka here have you used it', 'Have you used Docker?', 'Okay. Have you used it?', 'I see. Have you used that?']) {
      assert.equal(pronounExperienceSubject(q), null, q);
      assert.ok(!personalCommitmentNotice(q, 'technical-interview', true).includes(' Here "'), q);
    }
  });
});

describe('Looking for work and Technical Interview with a résumé: it is the full record (owner, 2026-11-27)', () => {
  for (const mode of ['looking-for-work', 'technical-interview']) {
    test(`${mode}: what it does not show is said plainly, then the general idea`, () => {
      const n = personalCommitmentNotice('Have you used Django?', mode, true, false, true, true);
      assert.match(n, /The evidence above is their full record for this\. If it shows it, say so and how they used it\. Tie it only to work the evidence names it in: one only in a skills list gets what they use it for, with no project or employer\./);
      assert.match(n, /If it does not, say so plainly in one short clause, then one sentence on what it is and what it is used for, then the closest experience the evidence states, from the same kind of work \(for a CI server, how they built or shipped code; for a test framework, how they tested\): "I haven't used Kafka myself\. It's a distributed log for streaming events between services, with topics split into partitions that consumer groups read in parallel\. The closest I've built is \.\.\."\. Never say they have used it\. Never mention the résumé, comment on the claim or the answer \("so I won't claim it", "it's on my résumé", "that's the honest answer on Kafka"\), or end on how quickly they would learn it \("a quick ramp", "I'd pick it up fast"\)\.\)$/);
      assert.doesNotMatch(n, /not a full list|do not say they have or have not/);
    });
  }
  test('the user\'s own words count as part of the record', () => {
    assert.match(personalCommitmentNotice('Have you used Django?', 'technical-interview', true, true, true, true), /^\(This asks whether the user has done something\. The evidence or what the user wrote about themselves above is their full record for this\./);
  });
  test('the "it" is still named', () => {
    assert.match(personalCommitmentNotice('Our pipeline runs on Kafka. Have you used it?', 'looking-for-work', true, false, true, true), /"I'd pick it up fast"\)\. Here "it" is Kafka: answer about Kafka, not about something an earlier question asked about\.\)$/);
  });
});

describe('everywhere else the earlier wording stands', () => {
  test('no résumé or source loaded: neither claimed nor denied', () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      const n = personalCommitmentNotice('Have you used Django?', mode, true, false, true, false);
      assert.match(n, /Otherwise do not say they have or have not: answer the substance, and name only the closest experience the evidence does show\.\)$/);
      assert.doesNotMatch(n, /full record/);
    }
  });
  test('General with a résumé: neither claimed nor denied', () => {
    const n = personalCommitmentNotice('Have you used Django?', 'general', true, false, true, true);
    assert.match(n, /do not say they have or have not/);
    assert.doesNotMatch(n, /full record/);
  });
  test('the user\'s own notes outside those modes are not a full list (2026-11-09)', () => {
    assert.match(personalCommitmentNotice('Have you used Rust?', 'general', true, true, true, true), /What they wrote is not a full list of what they have done: that it names one thing never means they have not done another, so no "I haven't", "I have not" or "not yet"\./);
  });
  test('not heard: no notice', () => {
    assert.equal(personalCommitmentNotice('Have you used Django?', 'technical-interview', false, false, true, true), '');
  });
  test('the composer passes whether a résumé, profile or file is loaded', () => {
    const src = fs.readFileSync(path.join(HERE, '..', 'generation', 'prompt-composer.ts'), 'utf8');
    assert.match(src, /const hasRecord = \(input\.profileSourceCount \?\? 0\) > 0 \|\| \(input\.attachedSourceCount \?\? 0\) > 0;/);
    assert.match(src, /personalCommitmentNotice\(d\.resolvedQuestion, policy\.id, Boolean\(input\.heardQuestion\), hasOwnWords, input\.typedByUser === true, hasRecord\)/);
  });
});
