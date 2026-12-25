// What was said earlier in a running meeting was not found in many languages. The word
// search took a Japanese or Chinese clause for one word, and it dropped the vowel signs
// of Hindi, so its words fell into pieces too short to search by. Of 60 facts said in a
// meeting it found 3 in Japanese, 5 in Chinese and 8 in Hindi (English 58). A question
// ending in "？" was also served as evidence for its own answer, and a request for the
// meeting so far got the recap in English only.
//
// Run with: npm run build:electron && node --test electron/context-intelligence/__tests__/MeetingInEveryLanguage2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (p) => import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence', p)).href);
const { createLiveTranscriptRetrievalPort, chunkLiveTranscript, asksForOverview } = await load('retrieval/live-transcript-port.js');
const { resolveQuestion } = await load('question/question-resolver.js');
const { decide } = await load('orchestration/orchestrator.js');

const scope = { userId: 'u', sessionId: 's' };
let seq = 0;
const ask = async (question, lines, recaps) => {
  const decision = decide({
    requestId: 'r', requestSequence: ++seq, surface: 'what-to-answer', modeId: 'team-meet', scope, sessionId: 's',
    transcriptQuestion: question, questionHeard: true, inLiveMeeting: true, hasAttachedDocuments: false, attachedSourceCount: 0,
  });
  const segments = [...lines, question].map((text, i) => ({ speaker: i % 3 ? 'interviewer' : 'user', text, timestamp: 1e12 + i * 9000, final: true }));
  const port = createLiveTranscriptRetrievalPort({ segments, userId: 'u', sessionId: 's', ...(recaps ? { recaps } : {}) });
  return (await port.retrieve({ decision })).evidence.map((e) => e.content);
};

const MEETINGS = {
  Hindi: {
    cities: 'बर्लिन पेरिस लंदन रोम वियना प्राग डबलिन एथेंस काहिरा शिकागो', teams: 'बिक्री अनुसंधान वित्त कानूनी रसद डिज़ाइन',
    fact: (c, t, v) => `${c} कार्यालय के ${t} विभाग का वार्षिक बजट ${v} हज़ार यूरो है, और यह हर तिमाही के बाद देखा जाता है।`, ask: (c, t) => `${c} कार्यालय के ${t} विभाग का बजट कितना है?`,
  },
  Japanese: {
    cities: 'ベルリン パリ ロンドン ローマ ウィーン プラハ ダブリン アテネ カイロ シカゴ', teams: '営業部 研究部 経理部 法務部 物流部 人事部',
    fact: (c, t, v) => `${c}支店${t}の年間予算は${v}千ユーロで、四半期ごとに見直されます。`, ask: (c, t) => `${c}支店${t}の予算はいくらですか？`,
  },
  Chinese: {
    cities: '柏林 巴黎 伦敦 罗马 华沙 雅典 开罗 迪拜 孟买 曼谷', teams: '销售部 研究部 财务部 法务部 物流部 人事部',
    fact: (c, t, v) => `${c}分公司${t}的年度预算是${v}千欧元，每个季度结束后复核一次。`, ask: (c, t) => `${c}分公司${t}的预算是多少？`,
  },
  Thai: {
    cities: 'เบอร์ลิน ปารีส ลอนดอน โรม เวียนนา ปราก ดับลิน เอเธนส์ ไคโร ชิคาโก', teams: 'ฝ่ายขาย ฝ่ายวิจัย ฝ่ายการเงิน ฝ่ายกฎหมาย ฝ่ายบุคคล ฝ่ายผลิต',
    fact: (c, t, v) => `งบประมาณประจำปีของ${t}สำนักงาน${c}คือ${v}พันยูโร และทบทวนทุกไตรมาส`, ask: (c, t) => `งบประมาณของ${t}สำนักงาน${c}เท่าไหร่`,
  },
};

describe('what was said earlier in the meeting is found', () => {
  for (const [language, m] of Object.entries(MEETINGS)) {
    test(language, async () => {
      const facts = m.cities.split(' ').flatMap((c) => m.teams.split(' ').map((t) => ({ c, t }))).map((f, i) => ({ ...f, v: 20_011 + i * 137, at: (i * 37) % 60 }));
      const lines = [...facts].sort((a, b) => a.at - b.at).map((f) => m.fact(f.c, f.t, f.v));
      const missed = [];
      for (const f of facts.filter((_, i) => i % 4 === 0)) {
        if (!(await ask(m.ask(f.c, f.t), lines)).some((text) => text.includes(String(f.v)))) missed.push(`${f.c} ${f.t}`);
      }
      assert.ok(missed.length <= 1, `15 asked, not found: ${missed.join(', ')}`);
    });
  }

  test('a question is no evidence for its own answer', async () => {
    for (const question of ['なぜ当社を志望されましたか？', '你为什么想加入我们公司？', 'ทำไมถึงอยากทำงานกับเรา', 'لماذا تريد العمل معنا؟']) {
      assert.deepEqual(await ask(question, []), [], question);
    }
  });

  test('a window holds about as much speech in every language', () => {
    const windows = (text) => chunkLiveTranscript(Array.from({ length: 60 }, () => ({ speaker: 'interviewer', text, final: true })));
    const lines = (text) => windows(text)[0].split('\n').length;
    const english = lines('The annual budget of the Berlin office is two hundred thousand euros, reviewed every quarter.');
    for (const text of ['ベルリン支店の年間予算は二十万ユーロで、四半期ごとに見直されます。', '柏林分公司的年度预算是二十万欧元，每个季度结束之后都会再复核一次。', '베를린 지점의 연간 예산은 이십만 유로이며 분기마다 다시 검토됩니다.']) {
      assert.ok(Math.abs(lines(text) - english) <= 2, `${lines(text)} lines, English ${english}: ${text}`);
    }
  });
});

describe('the meeting so far', () => {
  const RECAPS = [{ lines: 150, text: 'RECAP: the budget was agreed' }];

  test('the recap is served when it is asked for in another language', async () => {
    for (const question of ['Fasse das Meeting bisher zusammen', 'ここまでの内容をまとめてください', 'अब तक की मीटिंग का सारांश दो']) {
      assert.match((await ask(question, ['Okay, dann los.', 'はい。'], RECAPS)).join('\n'), /RECAP: the budget was agreed/, question);
    }
  });

  test('such a request is told from other questions', () => {
    for (const request of ['Summarize the meeting so far', 'Kannst du die wichtigsten Punkte nennen?', 'Hazme un resumen de la reunión', 'Resume la reunión', 'Fais-moi un résumé de la discussion', 'Faça um resumo da reunião',
      'Fammi un riassunto', 'Vat de vergadering samen', 'Sammanfatta mötet', 'Oppsummer møtet', 'Podsumuj spotkanie', 'Shrň schůzku', 'Подведи итоги встречи', 'Підсумуй зустріч', 'Toplantıyı özetle', 'Tóm tắt cuộc họp', 'Rangkum rapat ini',
      'Κάνε μια περίληψη', 'মিটিংয়ের সারাংশ দাও', 'أعطني ملخص الاجتماع', 'סכם את הפגישה', '要点を教えて', '总结一下会议', '지금까지 회의 내용을 요약해 줘', 'สรุปการประชุม']) assert.ok(asksForOverview(request), request);
    for (const question of ['What does my resume say about Kafka?', 'What is on your résumé?', 'Is the upload resumable?', 'Расскажите о вашем резюме', 'Fass dich kurz', 'Wie hoch ist das Budget?', '¿Qué experiencia tienes?',
      'これまでのご経験を教えてください', '请介绍一下你自己', '자기소개를 해 주세요', 'แนะนำตัวหน่อย', 'बजट कितना है?']) assert.ok(!asksForOverview(question), question);
  });
});

test('the last question of the other side is read from speech in every script', () => {
  for (const text of ['ご自身の強みは何ですか？', '你最大的优点是什么？', 'จุดแข็งของคุณคืออะไร', 'ما هي نقاط قوتك؟']) {
    const said = [{ role: 'interviewer', text, timestamp: 1000 }, { role: 'user', text: 'ok', timestamp: 2000 }];
    assert.equal(resolveQuestion({ transcript: said, now: 3000 }).source, 'transcript', text);
  }
  assert.equal(resolveQuestion({ transcript: [{ role: 'interviewer', text: 'はい、わかりました。', timestamp: 1000 }], now: 3000 }).source, 'none');
});
