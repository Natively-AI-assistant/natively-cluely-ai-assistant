// electron/llm/__tests__/ShortQuestionsInEveryLanguage2026_12_25.test.mjs
//
// "What should I say?" after a SHORT question ("予算は？", "多久？", "متى؟", "ทำไม"):
// the question finder knew the ASCII "?" only and counted words at spaces, so the
// line was thrown away as filler and the question before it, already answered, was
// answered again. 36 of these 50 were right in 3.3.3, every English one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { extractLatestQuestion } = require(path.join(dist, 'llm/transcriptQuestionExtractor.js'));
const { cleanTranscript } = require(path.join(dist, 'llm/transcriptCleaner.js'));
const { spokenWords, spokenSentences, spokenLanguage } = require(path.join(dist, 'utils/spokenWords.js'));

const TALKS = {
  English: ['Tell me about your last project.', 'It was a payment system for a bank.', ['And the budget?', 'Why?', 'For example?', 'How long?', 'When?', 'Which one?']],
  Japanese: ['前のプロジェクトについて教えてください。', '銀行の決済システムでした。', ['予算は？', 'なぜ？', '例えば？', '期間は？', 'いつ？', 'どちら？', '具体的には？', 'なぜですか？', '予算はいくらですか？']],
  Chinese: ['请介绍一下你上一个项目。', '是一家银行的支付系统。', ['预算呢？', '为什么？', '比如？', '多久？', '什么时候？', '哪一个？', '怎么做的？', '预算是多少？']],
  Thai: ['ช่วยเล่าโครงการล่าสุดของคุณ', 'เป็นระบบชำระเงินของธนาคาร', ['งบเท่าไหร่', 'ทำไม', 'นานไหม', 'เมื่อไหร่', 'อันไหน']],
  Korean: ['지난 프로젝트에 대해 말씀해 주세요.', '은행 결제 시스템이었습니다.', ['예산은요?', '왜요?', '예를 들면?', '기간은?', '언제?', '어느 것?']],
  Arabic: ['حدثني عن مشروعك الأخير.', 'كان نظام دفع لأحد البنوك.', ['والميزانية؟', 'لماذا؟', 'مثلا؟', 'متى؟', 'كم؟']],
  German: ['Erzählen Sie von Ihrem letzten Projekt.', 'Es war ein Zahlungssystem für eine Bank.', ['Und das Budget?', 'Warum?', 'Zum Beispiel?', 'Wie lange?', 'Wann?', 'Wieso?']],
  Russian: ['Расскажите о вашем последнем проекте.', 'Это была платёжная система для банка.', ['А бюджет?', 'Почему?', 'Например?', 'Сколько?', 'Когда?']],
};
const bare = (s) => String(s ?? '').replace(/[?？؟.。\s]/g, '').toLowerCase();
const talk = (lines) => lines.map(([role, text], i) => ({ role, text, timestamp: 1_000_000 + i * 12_000 }));
const asked = (first, answer, last) => extractLatestQuestion(talk([['interviewer', first], ['user', answer], ['interviewer', last]]), 8)?.latestQuestion;

for (const [language, [first, answer, lasts]] of Object.entries(TALKS)) {
  test(`${language}: the short question just asked is the one answered`, () => {
    for (const last of lasts) assert.ok(bare(asked(first, answer, last)).includes(bare(last)), `${last} -> ${asked(first, answer, last)}`);
  });
}

test('without a question mark too: a question word or a question particle alone', () => {
  for (const [language, last] of [['Japanese', 'なぜ'], ['Japanese', 'いつ。'], ['Chinese', '预算呢'], ['Chinese', '多久'], ['Korean', '왜요'], ['Arabic', 'متى']]) {
    assert.ok(bare(asked(TALKS[language][0], TALKS[language][1], last)).includes(bare(last)), last);
  }
});

test('a nod is still no question, in any language', () => {
  for (const [language, nods] of [['Japanese', ['はい。', 'ええ。', 'うん']], ['Chinese', ['好的。', '嗯。', '对。']], ['Korean', ['네.', '예.']], ['Arabic', ['نعم.']], ['Russian', ['Да.']], ['English', ['Ok.', 'Yes.', 'Hm.']]]) {
    for (const nod of nods) assert.equal(bare(asked(TALKS[language][0], TALKS[language][1], nod)), bare(TALKS[language][0]), nod);
  }
});

test('what the user said in Japanese or Chinese is part of the conversation, a nod is not', () => {
  const kept = (text) => cleanTranscript(talk([['user', text]])).length === 1;
  for (const text of ['銀行の決済システムでした。', 'はい、使いました。', '是一家银行的支付系统。', 'เป็นระบบชำระเงินของธนาคาร', '제가 다 했어요.']) assert.ok(kept(text), text);
  for (const text of ['はい。', '好的。', 'ครับ', '네.', 'I did.', 'Yes I do']) assert.ok(!kept(text), text);
  assert.ok(kept('It was a payment system.'));
});

test('words: a line with spaces is split at them as before, one without is taken apart', () => {
  for (const line of ['Tell me about yourself.', '  two  words ', '', 'Größe: 3,5 m², ok?', 'Расскажите о себе', '자기소개 부탁드립니다.', 'अपने बारे में बताइए।']) {
    assert.deepEqual(spokenWords(line), line.split(/\s+/).filter(Boolean));
  }
  assert.equal(spokenWords('はい。').length, 1);
  assert.ok(spokenWords('前の仕事を辞めた理由は何ですか？').length >= 8);
  assert.deepEqual(spokenSentences('はい。予算は？ Okay. Version 3.5 is out. ठीक है। आगे।'), ['はい。', '予算は？', 'Okay.', 'Version 3.5 is out.', 'ठीक है।', 'आगे।']);
});

test('language: told by the words, by what was said before when the line is short, and never guessed', () => {
  assert.equal(spokenLanguage('How would you shard the orders table?'), 'english');
  assert.equal(spokenLanguage('Sounds good.', 'We build software and we sell it to banks.'), 'english');
  assert.equal(spokenLanguage('Sounds good.'), 'unknown');
  assert.equal(spokenLanguage('Send me your résumé.'), 'english');
  for (const line of ['自己紹介をお願いします。', 'Расскажите о себе.', 'Erzählen Sie von sich.', 'Háblame de ti.', 'حدثني عن نفسك.']) assert.equal(spokenLanguage(line), 'other', line);
  assert.equal(spokenLanguage('Vertel eens over jezelf.', 'We gebruiken Postgres en Redis voor bijna alles.'), 'other');
  assert.equal(spokenLanguage('Wir nutzen dafür The Trade Desk und bauen den Rest selbst mit einem kleinen Team in Berlin auf.'), 'other');
});
