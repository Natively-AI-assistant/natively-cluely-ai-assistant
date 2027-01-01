// The search vector Auto Answer asks for while the interviewer still speaks, in every language, 2026-12-25.
//
// The answer reuses it when its question is nearly the same text, which saves the 450 to 650 ms of a hosted
// request. The words of both were counted at spaces: a question in Japanese or Chinese was one word, "too
// short to judge", and never had a vector early. No network, no platform branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { EmbeddingPipeline, isNearQueryText } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/rag/EmbeddingPipeline.js'));

// [what is known when the voice stops, the question, another question]
const ASKED = {
  English: ['what is the time complexity of your remove', 'What is the time complexity of your remove operation?', 'How would you shard the orders table across regions?'],
  Japanese: ['前の会社ではどのような仕事を担当していま', '前の会社ではどのような仕事を担当していましたか？', '五年後にはどのような自分になっていたいですか？'],
  Chinese: ['你在上一家公司主要负责什么', '你在上一家公司主要负责什么工作？', '你为什么想离开现在的公司？'],
  Thai: ['คุณรับผิดชอบงานอะไรบ้างในบริษัทก่อน', 'คุณรับผิดชอบงานอะไรบ้างในบริษัทก่อนหน้านี้', 'ทำไมคุณถึงอยากเปลี่ยนงานตอนนี้'],
  Korean: ['이전 회사에서 어떤 업무를 주로', '이전 회사에서 어떤 업무를 주로 담당하셨나요?', '왜 지금 회사를 떠나려고 하시나요?'],
  Hindi: ['पिछली कंपनी में आपकी मुख्य ज़िम्मेदारी', 'पिछली कंपनी में आपकी मुख्य ज़िम्मेदारी क्या थी?', 'आप अपनी नौकरी क्यों बदलना चाहते हैं?'],
};

/** A pipeline with a stand-in for a hosted provider; `calls` are the requests it would send. */
function pipeline() {
  const p = Object.create(EmbeddingPipeline.prototype);
  p.provider = { name: 'natively', space: 'natively:voyage:1024' };
  p.calls = [];
  p.getEmbeddingForQueryUncached = async (text) => { p.calls.push(text); return [text.length, 1, 2]; };
  return p;
}

for (const [language, [early, question, other]] of Object.entries(ASKED)) {
  test(`${language}: the question uses the early vector, another question does not`, async () => {
    const p = pipeline();
    p.warmQueryEmbedding(early);
    assert.deepEqual(p.calls, [early], 'asked for early');
    assert.deepEqual(await p.getEmbeddingForQuery(question, { retryBudgetMs: 1200 }), [early.length, 1, 2]);
    assert.deepEqual(p.calls, [early], 'and only once');
    await p.getEmbeddingForQuery(other, { retryBudgetMs: 1200 });
    assert.deepEqual(p.calls, [early, other]);
  });
}

test('a last word that is only half said does not matter, half a question does', () => {
  for (const [language, [, question]] of Object.entries(ASKED)) {
    const letters = question.replace(/[?？]$/, '');
    assert.ok(isNearQueryText(letters.slice(0, -1), question), language);
    assert.ok(!isNearQueryText(letters.slice(0, letters.length / 2), question), language);
  }
  for (const short of ['why', 'なぜ', '为什么', 'ทำไม']) assert.ok(!isNearQueryText(short, short), `${short}: too short to judge`);
});
