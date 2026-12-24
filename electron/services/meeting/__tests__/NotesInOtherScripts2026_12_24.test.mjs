// Notes of a meeting held in Russian, Japanese, Chinese or Hindi lost almost everything
// (2026-12-24): the keys that find duplicates kept only a-z and 0-9, so all text in another
// script had the same empty key. Decisions, action items, questions and risks were dropped,
// every finding landed under the first heading, an earlier meeting was never recognised, and
// the follow-up mail's subject was always replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const base = path.resolve(__dirname, '../../../../dist-electron/electron/services/meeting');
const load = (file) => import(pathToFileURL(path.join(base, file)).href);
const { MeetingSummarySchemaValidator } = await load('MeetingSummarySchemaValidator.js');
const { MeetingSummaryReducer, similar } = await load('MeetingSummaryReducer.js');
const { CrossMeetingRecall } = await load('CrossMeetingRecall.js');
const { FollowUpDraftGenerator } = await load('FollowUpDraftGenerator.js');

const MEETINGS = {
  English: {
    headings: ['Pricing', 'Launch'],
    decisions: ['We launch in the spring', 'The budget is approved', 'We keep the old contract'],
    actions: ['Anna sends the contract to the client', 'Boris prepares the demo'],
    questions: ['Who signs the contract?', 'When does the trial end?'],
    risks: ['The supplier may be late', 'Nobody owns security'],
    findings: [['The client wants a discount', 'The rival is cheaper'], ['The site is not ready', 'Tests take a week']],
  },
  Russian: {
    headings: ['Цены', 'Запуск'],
    decisions: ['Запускаемся весной', 'Бюджет утверждён', 'Старый договор оставляем'],
    actions: ['Анна отправит договор клиенту', 'Борис подготовит демо'],
    questions: ['Кто подписывает договор?', 'Когда заканчивается пробный период?'],
    risks: ['Поставщик может опоздать', 'Никто не отвечает за безопасность'],
    findings: [['Клиент просит скидку', 'Конкурент дешевле'], ['Сайт не готов', 'Тесты займут неделю']],
  },
  Japanese: {
    headings: ['価格', '公開'],
    decisions: ['春に公開する', '予算は承認された', '古い契約を維持する'],
    actions: ['アンナが契約書を顧客に送る', 'ボリスがデモを準備する'],
    questions: ['誰が契約書に署名するのか', '試用期間はいつ終わるのか'],
    risks: ['仕入先が遅れるかもしれない', 'セキュリティの担当者がいない'],
    findings: [['顧客は割引を求めている', '競合の方が安い'], ['サイトはまだ準備ができていない', 'テストに一週間かかる']],
  },
  Chinese: {
    headings: ['价格', '发布'],
    decisions: ['我们春天发布', '预算已经批准', '保留旧合同'],
    actions: ['安娜把合同发给客户', '鲍里斯准备演示'],
    questions: ['谁来签合同？', '试用期什么时候结束？'],
    risks: ['供应商可能会迟到', '没有人负责安全'],
    findings: [['客户想要折扣', '竞争对手更便宜'], ['网站还没有准备好', '测试需要一周']],
  },
  Hindi: {
    headings: ['कीमत', 'लॉन्च'],
    decisions: ['हम वसंत में लॉन्च करेंगे', 'बजट मंज़ूर हो गया है', 'पुराना अनुबंध रखेंगे'],
    actions: ['अन्ना ग्राहक को अनुबंध भेजेगी', 'बोरिस डेमो तैयार करेगा'],
    questions: ['अनुबंध पर कौन हस्ताक्षर करेगा?', 'परीक्षण अवधि कब खत्म होगी?'],
    risks: ['आपूर्तिकर्ता देर कर सकता है', 'सुरक्षा की ज़िम्मेदारी किसी की नहीं है'],
    findings: [['ग्राहक छूट चाहता है', 'प्रतिद्वंद्वी सस्ता है'], ['साइट तैयार नहीं है', 'परीक्षण में एक सप्ताह लगेगा']],
  },
};

/** Two overlapping parts of one meeting that both report the same points, through the real validator and reducer. */
function writeNotes(m, withTemplate) {
  const validator = new MeetingSummarySchemaValidator();
  const evidence = (q) => [{ t: 5, q }];
  const reply = (part) => ({
    brief: m.decisions[part],
    topics: m.headings,
    decisions: m.decisions.map((text) => ({ text, evidence: evidence(text), confidence: 'high' })),
    actionItems: m.actions.map((text) => ({ text, explicitness: 'explicit', evidence: evidence(text), confidence: 'high' })),
    openQuestions: m.questions.map((text) => ({ text })),
    risks: m.risks.map((text) => ({ text, severity: 'high' })),
    modeSpecificFindings: Object.fromEntries(m.headings.map((h, i) => [h, m.findings[i].map((text) => ({ text, evidence: evidence(text) }))])),
  });
  const atoms = [0, 1].map((i) => ({ ...validator.validateAndRepairAtoms(reply(i), i, withTemplate ? { allowedSectionTitles: m.headings } : {}), chunkIndex: i }));
  return validator.validateAndRepairSummary(new MeetingSummaryReducer().reduce({
    title: 'x', atoms,
    normalizedTranscript: { totalChars: 9000, totalTokensEstimate: 2200, qualityWarnings: [], speakerQuality: 'good' },
    modeNoteSections: withTemplate ? m.headings.map((title) => ({ title, description: '' })) : [],
    generation: {},
  }));
}

for (const [language, m] of Object.entries(MEETINGS)) {
  for (const withTemplate of [true, false]) {
    test(`${language}: every point is kept once, under its own heading (${withTemplate ? "the mode's sections" : 'no template'})`, () => {
      const notes = writeNotes(m, withTemplate);
      const texts = (list) => list.map((x) => x.text);
      assert.deepEqual(texts(notes.decisions), m.decisions);
      assert.deepEqual(texts(notes.actionItems), m.actions);
      assert.deepEqual(texts(notes.openQuestions), m.questions);
      assert.deepEqual(texts(notes.risks), m.risks);
      assert.deepEqual(notes.topics, m.headings);
      assert.deepEqual(notes.sections.filter((s) => m.headings.includes(s.title)).map((s) => [s.title, texts(s.bullets)]), m.headings.map((h, i) => [h, m.findings[i]]));
    });
  }
}

test('one point said twice is still one, and two points that differ in a word stay two', () => {
  assert.equal(similar('Бюджет утверждён.', 'бюджет утверждён'), true);
  assert.equal(similar('Утверждён бюджет на следующий год', 'Бюджет на следующий год утверждён'), true);
  assert.equal(similar('Отправить договор клиенту до пятницы', 'Отправить счёт клиенту до пятницы'), false);
  assert.equal(similar('अगले साल का बजट मंज़ूर हो गया है', 'अगले साल का अनुबंध मंज़ूर हो गया है'), false);
  assert.equal(similar('Khách hàng đồng ý ký hợp đồng', 'Khách hàng từ chối ký hợp đồng'), false, 'agrees / refuses to sign');
  // Western European text is compared as it always was; whole words would merge these two.
  assert.equal(similar('Augmenter le budget publicité de 10 %', 'Réduire le budget publicité de 10 %'), false);
});

test('an open question from the last meeting is recognised in Russian', () => {
  const prior = { id: 'm1', title: 'Планёрка', date: '', openQuestions: ['Кто подписывает договор?'], risks: [], actionItems: [], decisions: [] };
  const recall = (text) => new CrossMeetingRecall().compute({ openQuestions: [{ text }], risks: [] }, [prior]).carriedOpenQuestions.length;
  assert.equal(recall('Кто подписывает договор с банком?'), 1);
  assert.equal(recall('Сколько стоит лицензия?'), 0);
});

test('a follow-up subject in another script is kept when it is about the notes', async () => {
  const subjectFor = async (subject, title, points) => {
    const llm = { generateMeetingSummary: async () => JSON.stringify({ subject, body: 'x'.repeat(40) }) };
    const summary = { title, overview: points[0], tldr: points, decisions: [], actionItems: [], openQuestions: [], whatChanged: [] };
    return (await new FollowUpDraftGenerator(llm).generate({ summary, mode: 'sales' })).subject;
  };
  assert.equal(await subjectFor('Подписание договора в пятницу', 'Встреча', ['Договор отправим клиенту завтра']), 'Подписание договора в пятницу');
  assert.equal(await subjectFor('合同的下一步', '周会记录', ['安娜把合同发给客户']), '合同的下一步');
  assert.equal(await subjectFor('Поездка на море', 'Встреча с банком', ['Договор отправим клиенту завтра']), 'Встреча с банком', 'nothing to do with the notes: the title, as before');
  assert.equal(await subjectFor('Contract next steps', 'Встреча', ['Договор отправим клиенту завтра']), 'Contract next steps', 'as before');
});
