// Text files that are not UTF-8 (2026-12-24).
//
// Excel's plain "CSV", Notepad on older Windows and many exports write the code
// page of the computer they ran on. Read as UTF-8, every letter outside ASCII
// became U+FFFD, in the stored file, in the search and in the answer.
//
// The texts below are encoded for real and read back by the compiled module and
// through the upload path. No platform branch: the computer's languages are passed in.
//
// Run: npm run build:electron && node --test electron/services/__tests__/TextFilesNotInUtf8_2026_12_24.test.mjs

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron/services');
const { extractSafeDocumentText } = require(path.join(dist, 'SafeDocumentTextExtractor.js'));
const decodeText = (...args) => require(path.join(dist, 'textEncoding.js')).decodeText(...args);

/** The bytes of a text in an old encoding: the decoder's table, turned around. */
const tables = new Map();
function encode(text, encoding) {
  let table = tables.get(encoding);
  if (!table) {
    tables.set(encoding, table = new Map());
    const decoder = new TextDecoder(encoding);
    const learn = (bytes) => { const c = decoder.decode(Uint8Array.from(bytes)); if ([...c].length === 1 && c !== '\ufffd' && !table.has(c)) table.set(c, bytes); };
    for (let b = 0x80; b < 0x100; b++) learn([b]);
    if (!/^(windows|mac)/.test(encoding)) for (let a = 0x81; a < 0xff; a++) for (let b = 0x40; b < 0xff; b++) learn([a, b]);
  }
  return Buffer.from([...text].flatMap((c) => (c < '\x80' ? [c.charCodeAt(0)] : table.get(c) ?? assert.fail(`${encoding} has no ${c}`))));
}

const TEXTS = {
  'de-DE': ['Kunde;Umsatz;Region\nMüller GmbH;12.500 €;Köln\nBäckerei Weiß;8.300 €;Düsseldorf\n', 'windows-1252', 'windows-1250', 'macintosh'],
  'fr-FR': ['Société;Chiffre d’affaires;Ville\nÉlevage Noël;4 200 €;Besançon\nCafé très frais;900 €;Nîmes\n', 'windows-1252', 'macintosh'],
  'es-ES': ['Año;Ventas;País\n2025;1.200 €;España\n¿Qué pasó en mayo? Subió un 12 %;;\n', 'windows-1252', 'macintosh'],
  'en-GB': ['Notes\nWe don’t ship on Friday – ever.\n“Later” costs £5 more…\n', 'windows-1252', 'macintosh'],
  'pl-PL': ['Klient;Kwota;Miasto\nŻabka;12 500 zł;Łódź\nPiekarnia Świętego Józefa;900 zł;Gdańsk\n', 'windows-1250'],
  'cs-CZ': ['Zákazník;Částka;Město\nPekařství U Růže;900 Kč;Plzeň\n', 'windows-1250'],
  'hu-HU': ['Ügyfél;Összeg;Város\nKovács Fűszer;900 Ft;Győr\n', 'windows-1250'],
  'tr-TR': ['Müşteri;Tutar;Şehir\nYılmaz Ticaret;900 TL;İzmir\n', 'windows-1254'],
  'ru-RU': ['Клиент;Сумма;Город\nООО Ромашка;125000;Москва\nИП Иванов;83000;Казань\n', 'windows-1251'],
  'el-GR': ['Πελάτης;Ποσό;Πόλη\nΑφοί Παπαδόπουλοι;900;Αθήνα\n', 'windows-1253'],
  'he-IL': ['לקוח;סכום;עיר\nמאפיית לחם;900;חיפה\n', 'windows-1255'],
  'ar-SA': ['العميل;المبلغ;المدينة\nشركة النور;900;الرياض\n', 'windows-1256'],
  'th-TH': ['ลูกค้า;ยอดขาย;เมือง\nร้านกาแฟ;900;เชียงใหม่\n', 'windows-874'],
  'ja-JP': ['顧客,売上,地域\n株式会社ミドリ,125000,東京\nカフェ・さくら,83000,大阪市北区\n', 'shift_jis'],
  'ko-KR': ['고객,매출,지역\n주식회사 초록,125000,서울\n빵집 하늘,83000,부산광역시\n', 'euc-kr'],
  'zh-Hans-CN': ['客户,销售额,城市\n北京绿叶科技有限公司,125000,北京\n情人咖啡,83000,上海\n', 'gb18030'],
  'zh-Hant-TW': ['客戶,銷售額,城市\n綠葉科技股份有限公司,125000,台北\n情人咖啡,83000,高雄\n', 'big5'],
};

describe('a file in an old encoding', () => {
  for (const [language, [text, ...encodings]] of Object.entries(TEXTS)) {
    for (const encoding of encodings) {
      test(`${language}, ${encoding}: read as written, on a computer in that language or an English one that has it`, () => {
        const bytes = encode(text, encoding);
        assert.ok(bytes.toString('utf8').includes('\ufffd'), 'the test is not about UTF-8');
        assert.equal(decodeText(bytes, [language, 'en-US']), text);
        assert.equal(decodeText(bytes, ['en-US', language]), text);
      });
    }
  }

  test('from somewhere else: German, French, Russian, Japanese and Chinese files on computers without these languages', () => {
    for (const from of ['de-DE', 'fr-FR', 'es-ES', 'en-GB', 'ru-RU', 'ja-JP', 'zh-Hans-CN', 'zh-Hant-TW']) {
      const [text, ...encodings] = TEXTS[from];
      for (const encoding of encodings) for (const here of ['en-US', 'ar-SA']) assert.equal(decodeText(encode(text, encoding), [here]), text, `${from} ${encoding} on ${here}`);
    }
    for (const from of ['de-DE', 'en-GB']) assert.equal(decodeText(encode(TEXTS[from][0], 'windows-1252'), ['ru-RU', 'ja-JP', 'pl-PL']), TEXTS[from][0]);
  });

  test('a pound, yen or cent sign before a unit is no letter of another language', () => {
    const texts = ['Year,Revenue (£m)\n2023,14.2\n', 'Region,Sales £k\nNorth,140\n', 'Costs in £bn\n3\n', 'Turnover (£million)\n5\n', 'Net £Value,Gross £Value\n1,2\n', 'Budget (¥m)\n120\n', 'Rate ¢per unit\n5\n', 'We don’t report in £k\n'];
    for (const text of texts) for (const here of ['en-GB', 'en-US', 'de-DE', 'ja-JP']) assert.equal(decodeText(encode(text, 'windows-1252'), [here]), text, here);
    assert.equal(decodeText(encode('Miasto;Kwota\nŁódź;5\n', 'windows-1250'), ['en-US']), 'Miasto;Kwota\nŁódź;5\n', 'and "£ódŸ" still is one');
  });

  test('one character in a long English file is enough', () => {
    const text = 'id,comment\n' + '1,fine\n'.repeat(20_000) + '2,we don’t ship there\n';
    assert.equal(decodeText(encode(text, 'windows-1252'), ['en-US']), text);
  });
});

describe('UTF-8 is still read as UTF-8', () => {
  const everywhere = ['en-US', 'ru-RU', 'ja-JP', 'zh-CN', 'pl-PL', 'ar-SA'];
  test('whole', () => {
    for (const [text] of Object.values(TEXTS)) for (const here of everywhere) assert.equal(decodeText(Buffer.from(text), [here]), text);
  });
  test('with a broken byte in it, or cut off inside a character', () => {
    for (const [text] of [...Object.values(TEXTS), ['We don’t ship on Friday. ']]) {
      const broken = Buffer.from(text.repeat(20));
      broken[broken.findIndex((b, i) => i > broken.length / 2 && b >= 0x80)] = 0x21;
      const cut = Buffer.from(text.repeat(20)).subarray(0, -1 - [...Buffer.from(text)].reverse().findIndex((b) => b >= 0x80));
      for (const here of everywhere) {
        assert.equal(decodeText(broken, [here]), broken.toString('utf8'));
        assert.equal(decodeText(cut, [here]), cut.toString('utf8'));
      }
    }
  });
});

describe('an uploaded file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-encodings-'));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, language, encoding] of [['umsatz.csv', 'de-DE', 'windows-1252'], ['klienty.csv', 'ru-RU', 'windows-1251'], ['notes.txt', 'en-GB', 'windows-1252']]) {
    test(name, async () => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, encode(TEXTS[language][0], encoding));
      assert.equal((await extractSafeDocumentText(file)).content, TEXTS[language][0]);
    });
  }
  test('a binary file under a text name is still refused', async () => {
    const file = path.join(dir, 'x.csv');
    fs.writeFileSync(file, Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0xe9, 0xff]));
    await assert.rejects(() => extractSafeDocumentText(file), /looks binary despite \.csv/);
  });
});
