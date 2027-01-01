// A long reference file in Japanese, Chinese or Thai answered no question while the
// search model was not there: offline, rate limited, or the file still being indexed.
// These languages put no space between words, so the word search took a whole clause
// for one word, and a question never shared one with the file (0 of 120 questions found
// anything in 3.3.3; in English 120 of 120).
//
// Run with: npm run build:electron && node --test electron/services/__tests__/FilesWithoutSpaces2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron', p)).href;
const { wordsOf } = await import(dist('services/modes/lexicalTokens.js'));
const { ModeHybridRetriever } = await import(dist('services/modes/ModeHybridRetriever.js'));

describe('the words of a text written without spaces', () => {
  const words = (text) => wordsOf(text, { shortNumerics: true });

  test('Japanese: words of two letters count, endings of two letters do not', () => {
    assert.deepEqual(words('ベルリン支店の家賃は毎月いくらですか？'), ['ベルリン', '支店', '家賃', '毎月', 'いくら']);
    assert.deepEqual(words('人々の様々な意見'), ['人々', '様々', '意見']);
  });

  test('Chinese', () => {
    assert.deepEqual(words('柏林分公司的年度预算是多少？'), ['柏林', '公司', '年度', '预算', '多少']);
  });

  test('Thai and Lao: the vowel "am" is not taken apart', () => {
    const thai = words('งบประมาณประจำปีของสำนักงานเบอร์ลิน');
    for (const word of ['ประมาณ', 'ประจำ', 'สำนักงาน', 'เบอร์ลิน']) assert.ok(thai.includes(word), `${word} in ${thai}`);
    assert.ok(words('ຄ່າເຊົ່າຫ້ອງການປະຈຳເດືອນ').includes('ປະຈຳ'));
  });

  test('names and numbers between them stay whole', () => {
    const mixed = words('INC-2601の原因とKubernetesの導入時期は2024年です');
    for (const word of ['inc-2601', '2601', '原因', 'kubernetes', '導入', '2024']) assert.ok(mixed.includes(word), `${word} in ${mixed}`);
  });
});

const offline = async () => { throw new Error('offline'); };
const search = (content, query) => new ModeHybridRetriever(
  { prepare: () => ({ get: () => null, all: () => [], run: () => {} }), exec: () => {} },
  { searchSimilar: async () => [], hasEmbeddings: () => false },
  { isReady: () => true, getEmbeddingForQuery: offline, getEmbeddingsWithFallback: offline, getEmbedding: offline, getActiveProviderName: () => 'offline' },
).retrieve({ query, modeId: 'm1', files: [{ id: 'f1', modeId: 'm1', fileName: 'handbook.pdf', content, createdAt: new Date().toISOString() }], tokenBudget: 10_000, topK: 16 });

describe('a long file is searched by its words', () => {
  const HANDBOOKS = {
    Japanese: {
      cities: 'ベルリン パリ ロンドン ローマ ウィーン プラハ ダブリン アテネ カイロ シカゴ ボストン ハバナ', teams: '営業部 研究部 経理部 法務部 物流部 人事部 広報部 開発部 製造部 購買部',
      heading: (c, t) => `${c}支店${t}`, fact: (c, t, v) => `${c}支店${t}の年間予算は${v}千ユーロです。予算は十一月に決まり、四半期ごとに見直されます。`,
      filler: '会議室は一週間前から予約でき、使用後は机と椅子を元の位置に戻してください。来客がある場合は受付に名前と時間を伝えます。', ask: (c, t) => `${c}支店${t}の年間予算はいくらですか？`,
    },
    Chinese: {
      cities: '柏林 巴黎 伦敦 罗马 华沙 雅典 开罗 迪拜 孟买 曼谷 悉尼 利马', teams: '销售部 研究部 财务部 法务部 物流部 人事部 公关部 开发部 制造部 采购部',
      heading: (c, t) => `${c}分公司${t}`, fact: (c, t, v) => `${c}分公司${t}的年度预算是${v}千欧元。预算在十一月确定，每个季度结束后复核一次。`,
      filler: '会议室可以提前一周预订，使用后请把桌椅放回原来的位置。如果有客人来访，请把姓名和时间告诉前台。', ask: (c, t) => `${c}分公司${t}的年度预算是多少？`,
    },
    Thai: {
      cities: 'เบอร์ลิน ปารีส ลอนดอน โรม เวียนนา ปราก ดับลิน เอเธนส์ ไคโร ชิคาโก บอสตัน ฮาวานา', teams: 'ฝ่ายขาย ฝ่ายวิจัย ฝ่ายการเงิน ฝ่ายกฎหมาย ฝ่ายโลจิสติกส์ ฝ่ายบุคคล ฝ่ายประชาสัมพันธ์ ฝ่ายพัฒนา ฝ่ายผลิต ฝ่ายจัดซื้อ',
      heading: (c, t) => `สำนักงาน${c}${t}`, fact: (c, t, v) => `งบประมาณประจำปีของ${t}สำนักงาน${c}คือ${v}พันยูโร งบนี้กำหนดในเดือนพฤศจิกายนและทบทวนทุกไตรมาส`,
      filler: 'ห้องประชุมจองล่วงหน้าได้หนึ่งสัปดาห์ หลังใช้งานกรุณาจัดโต๊ะและเก้าอี้กลับที่เดิม หากมีแขกมาเยี่ยมให้แจ้งชื่อและเวลากับแผนกต้อนรับ ', ask: (c, t) => `งบประมาณประจำปีของ${t}สำนักงาน${c}เท่าไหร่`,
    },
  };

  for (const [language, h] of Object.entries(HANDBOOKS)) {
    test(`${language}: the asked budget is among the pieces found`, async () => {
      const offices = h.cities.split(' ').flatMap((c) => h.teams.split(' ').map((t) => ({ c, t })));
      offices.forEach((o, i) => { o.v = 20_011 + i * 137; });
      const content = offices.map(({ c, t, v }) => `## ${h.heading(c, t)}\n\n${h.fact(c, t, v)}${h.filler.repeat(17)}`).join('\n\n');
      assert.ok(content.length > 96_000, `${content.length} characters: longer than what is read whole`);
      const missed = [];
      for (const { c, t, v } of offices.filter((_, i) => i % 9 === 0)) {
        const { chunks } = await search(content, h.ask(c, t));
        if (!chunks.some((chunk) => chunk.text.includes(String(v)))) missed.push(`${c} ${t}`);
      }
      assert.deepEqual(missed, []);
    });
  }
});
