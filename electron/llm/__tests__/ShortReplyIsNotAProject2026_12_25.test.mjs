// "How big was the team?" "Five people." "What was the hardest part of it?" was asked of the model as "the hardest part
// of Five": any reply of up to three words that begins with a capital was taken for the name of a project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/llm', file));
const { resolveLiveFollowup } = built('liveSessionMemory.js');
const { extractTranscriptEntities } = built('transcriptEntityExtractor.js');

const follow = (asked, reply, next) => resolveLiveFollowup({
  turns: [{ role: 'interviewer', text: asked, t: 20 }, { role: 'user', text: reply, t: 30 }, { role: 'interviewer', text: next, t: 40 }],
  latestQuestion: next, now: 40, mode: 'interview', surface: 'what_to_answer',
}).resolvedQuestion || next;

for (const [asked, reply] of [
  ['How big was the team?', 'Five people.'], ['How big was the team?', 'Mostly backend.'], ['How big was the team?', 'Eight of us.'], ['Where are you based?', 'Berlin.'],
  ['What is your notice period?', 'Thirty days.'], ['When can you start?', 'Monday morning.'], ['Who led it?', 'Priya.'], ['How long did you work on the project?', 'Two years.'],
]) {
  test(`${asked} ${reply}`, () => {
    for (const next of ['What was the hardest part of it?', 'Why did you build it that way?', 'What was the tech stack for that project?']) assert.equal(follow(asked, reply, next), next);
  });
}

test('a name in reply to a question about a project is one', () => {
  assert.match(follow('What is the project you are most proud of?', 'Natively.', 'What was the hardest part of it?'), /hardest part of Natively/);
  assert.match(follow('What are you working on?', 'The Atlas project.', 'What was the hardest part of it?'), /hardest part of Atlas/);
  assert.deepEqual(extractTranscriptEntities('Natively.', 'user').map((e) => e.value), ['Natively'], 'also when the question is not known');
});
