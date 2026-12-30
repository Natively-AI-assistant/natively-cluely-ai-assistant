// Questions about a finished meeting (2026-12-30, owner's decision): a provider reuses the start of a prompt it saw
// a moment ago only as far as it is identical. The hint for the kind of question stood BEFORE the transcript, so
// "What did we decide?" after "Who said that?" paid for the whole transcript again (about 10,200 tokens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { buildRAGPrompt } = await import(pathToFileURL(path.join(process.cwd(), 'dist-electron/electron/rag/prompts.js')).href);
const transcript = Array.from({ length: 200 }, (_, i) => `[THEM]: line ${i} about the pricing page`).join('\n');
const INTENTS = ['decision_recall', 'speaker_lookup', 'action_items', 'summary', 'open_question'];

for (const scope of ['meeting', 'global']) {
  test(`${scope}: every kind of question shares the prompt up to the end of the transcript`, () => {
    const prompts = INTENTS.map((intent) => buildRAGPrompt('What was settled?', transcript, scope, intent));
    const end = prompts[0].indexOf(transcript) + transcript.length;
    assert.ok(end > transcript.length);
    for (const p of prompts) assert.equal(p.slice(0, end), prompts[0].slice(0, end));
  });

  test(`${scope}: the hint is still there, between the transcript and the question`, () => {
    const p = buildRAGPrompt('What was settled?', transcript, scope, 'decision_recall');
    const hint = p.indexOf('FOCUS: Look for decisions');
    assert.ok(hint > p.indexOf(transcript) + transcript.length, 'after the transcript');
    assert.ok(hint < p.indexOf('USER QUESTION: What was settled?'), 'before the question');
    assert.equal(p.split('FOCUS:').length, 2, 'once');
  });

  test(`${scope}: an open question has no hint and the question is the end of the prompt`, () => {
    const p = buildRAGPrompt('Why?', transcript, scope, 'open_question');
    assert.ok(!p.includes('FOCUS:') && !p.includes('{intentHint}'));
    assert.ok(p.endsWith(`${transcript}\n\nUSER QUESTION: Why?`));
  });
}
