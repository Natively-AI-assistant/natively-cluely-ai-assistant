// A page of text pasted into the question field, or a long table, stopped the
// whole app for seconds: every word of it was looked up in every section of
// every file, the text was read again from the top before each capitalised word,
// and a long number was tried from each of its digits (2026-12-25, also in 3.3.3).
// The time limits are far above what the work takes (under 0.2 s here, 3 to 200 s
// before), so that a busy computer does not fail them.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = process.env.NATIVELY_TEST_IPC_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const load = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron', file));
const { includesPlannerTerm, textsHoldingPlannerTerms } = load('services/modes/retrievalTextMatch.js');
const { buildDocumentMap, resolveTargetSections } = load('services/modes/DocumentMap.js');
const { extractEntities } = load('context-intelligence/question/conversation-state.js');
const { decide } = load('context-intelligence/orchestration/orchestrator.js');
const { createLiveTranscriptRetrievalPort } = load('context-intelligence/retrieval/live-transcript-port.js');

const asked = (question) => decide({
  requestId: 'r', requestSequence: 1, surface: 'manual-chat', modeId: 'team-meet', scope: { userId: 'u', sessionId: 's' }, sessionId: 's', manualQuestion: question,
});

const LIMIT_MS = 2500;
const inTime = async (work) => {
  const t = performance.now();
  const result = await work();
  const ms = performance.now() - t;
  assert.ok(ms < LIMIT_MS, `took ${ms.toFixed(0)} ms`);
  return result;
};

describe('which sections hold which words of the question', () => {
  const texts = [
    'The gripper weighs 2 kg. State-of-the-art ROS# tools, 480 episodes at 25Hz.',
    'Studies of policies; a co-op budget --long -flag openvla-oft x1',
    'naïve café, İstanbul, STRASSE. robotics robot-arm',
    '',
  ];

  test('all at once gives what one word in one text gives', () => {
    const terms = ['weigh', 'weight', 'weighs', 'study', 'policy', 'ros#', 'ros', '-of-', '-flag', '--long', 'of-the', '480', '25hz', '26hz', 'openvla-oft',
      'openvla-ofts', 'x1', 'budgets', 'budge', 'robot', 'robots', 'caf', 'cafe', 'stanbul', 'strasse', 'strase', 'the', 'art', 'zzz', 'Gripper'];
    const all = textsHoldingPlannerTerms(texts, terms);
    for (const term of terms) assert.deepEqual(all.get(term), texts.map((text) => includesPlannerTerm(text, term)), term);
    // The list above holds both answers, and the one-letter differences.
    assert.deepEqual(all.get('weight'), [true, false, false, false]);
    assert.deepEqual(all.get('policy'), [false, true, false, false]);
    assert.deepEqual(all.get('zzz'), [false, false, false, false]);
  });

  test('a pasted page over a book of 1,200 sections', async () => {
    const word = (n) => `w${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + ((n >> 3) % 26))}${String.fromCharCode(97 + ((n >> 6) % 26))}rd`;
    const heads = Array.from({ length: 1200 }, (_, i) => `${1 + Math.floor(i / 20)}.${1 + (i % 20)} ${i === 700 ? 'Battery replacement' : `Topic ${word(i * 7)}`}`);
    const book = `Table of Contents\n${heads.map((h, i) => `${h} ........ ${i + 5}`).join('\n')}\n\n${heads.map((h, i) => `${h}\n\n${Array.from({ length: 220 }, (_, k) => word(i * 31 + k * k)).join(' ')}${i === 700 ? ' the battery is replaced by unscrewing the lid' : ''}.\n`).join('\n')}`;
    const map = buildDocumentMap(book);
    assert.ok(map.hasToc);
    const pasted = Array.from({ length: 1500 }, (_, k) => `${word(k * 13)}x${String.fromCharCode(97 + (k % 26))}`).join(' ');
    const sections = await inTime(() => resolveTargetSections(`How is the battery replaced? ${pasted}`, map));
    assert.equal(sections[0], '36.1');
  });
});

describe('names in a long pasted text', () => {
  test('what counts as a name is as before', () => {
    assert.deepEqual(extractEntities('Tell me about the Cassandra migration.'), ['Cassandra']);
    assert.deepEqual(extractEntities('Balance or do it layer 4 versus layer 7?'), []);
    assert.deepEqual(extractEntities('Redis is fast. We moved to Redis in spring. Kafka came later.'), ['Redis']);
    assert.deepEqual(extractEntities('AWS bills. The nodeCount in app.config and user_id.'), ['AWS', 'nodeCount', 'app.config', 'user_id']);
    assert.deepEqual(extractEntities('  Balance first'), ['Balance']);
    assert.deepEqual(extractEntities(Array.from({ length: 30 }, (_, i) => `we use Tool${i}`).join(' ')).length, 8);
  });

  test('400,000 characters of plain sentences', async () => {
    const text = Array.from({ length: 9000 }, (_, i) => `Nobody had seen it. The queue was slow on day ${i}.`).join(' ');
    assert.deepEqual(await inTime(() => extractEntities(text)), []);
  });
});

test('a number of 60,000 digits in the question', async () => {
  const digits = '1234567890'.repeat(6000);
  const decision = await inTime(() => asked(`What is wrong with ${digits}?`));
  assert.ok(decision.retrievalPlan);
});

test('a pasted list that stands in the running meeting too', async () => {
  const list = Array.from({ length: 12000 }, (_, i) => `${i}. point ${i}`).join('\n');
  const segments = [
    { speaker: 'interviewer', text: 'The launch target moved to the second week of March.', timestamp: 1, final: true },
    ...list.match(/[\s\S]{1,900}/g).map((text, i) => ({ speaker: 'user', text, timestamp: 2 + i, final: true })),
  ];
  const port = createLiveTranscriptRetrievalPort({ segments, userId: 'u', sessionId: 's' });
  assert.ok(port);
  const decision = await inTime(() => asked(`What did we say about the launch target?\n${list}`));
  await inTime(() => port.retrieve({ decision }));
});
