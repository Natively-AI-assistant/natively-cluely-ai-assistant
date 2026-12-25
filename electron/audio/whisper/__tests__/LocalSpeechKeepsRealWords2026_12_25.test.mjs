// Words the local speech models heard and the app threw away (2026-12-25).
//
// 1. The guard against repetition loops measured a text in bytes. A letter of Hindi,
//    Tamil or Thai is three bytes, of which the first two hardly change, so any long
//    text compresses like a loop: 71 of 100 ordinary Hindi passages of 350 to 520
//    letters were dropped, 90 of 100 in Thai.
// 2. "Too short" was one character: 对 or 네 is a whole answer.
// 3. The speech process that waits, loaded, for the next meeting can end while nobody
//    uses it. It was handed to the meeting all the same: that channel had no text, and
//    no error, for the whole meeting.
//
// Text and Node only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/audio/whisper/__tests__/LocalSpeechKeepsRealWords2026_12_25.test.mjs

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = (p) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../dist-electron/electron', p);
const { looksLikeLoop } = require(dist('audio/whisper/whisperSilenceGuard.js'));
const { filterHallucination } = require(dist('audio/whisper/hallucinationFilter.js'));

const SPOKEN = {
  hindi: 'मैं पिछले तीन साल से एक भुगतान कंपनी में काम कर रहा हूँ, जहाँ हमारी टीम ने पुरानी प्रणाली को धीरे धीरे नई सेवाओं में बदला और ग्राहकों की शिकायतें लगभग आधी हो गईं। उसके बाद मुझे डेटा टीम का नेतृत्व करने का मौका मिला, जो मुझे बहुत पसंद आया क्योंकि वहाँ हर दिन कुछ नया सीखने को मिलता था। सबसे मुश्किल हिस्सा था लोगों को यह समझाना कि बदलाव क्यों ज़रूरी है, और इसके लिए हमने हर हफ़्ते छोटी बैठकें रखीं।',
  tamil: 'நான் கடந்த மூன்று ஆண்டுகளாக ஒரு கட்டண நிறுவனத்தில் வேலை செய்து வருகிறேன், அங்கு எங்கள் குழு பழைய அமைப்பை மெதுவாக புதிய சேவைகளுக்கு மாற்றியது, வாடிக்கையாளர்களின் புகார்கள் பாதியாக குறைந்தன. அதன் பிறகு தரவு குழுவை வழிநடத்தும் வாய்ப்பு எனக்கு கிடைத்தது, அது எனக்கு மிகவும் பிடித்திருந்தது.',
  telugu: 'నేను గత మూడు సంవత్సరాలుగా ఒక చెల్లింపుల కంపెనీలో పనిచేస్తున్నాను, అక్కడ మా బృందం పాత వ్యవస్థను నెమ్మదిగా కొత్త సేవలకు మార్చింది, వినియోగదారుల ఫిర్యాదులు దాదాపు సగానికి తగ్గాయి. ఆ తర్వాత డేటా బృందాన్ని నడిపించే అవకాశం నాకు వచ్చింది, అది నాకు చాలా నచ్చింది.',
  thai: 'ผมทำงานที่บริษัทด้านการชำระเงินมาสามปีแล้ว ทีมของเราค่อยย้ายระบบเก่าไปเป็นบริการใหม่ และข้อร้องเรียนจากลูกค้าลดลงประมาณครึ่งหนึ่ง หลังจากนั้นผมได้รับโอกาสให้เป็นหัวหน้าทีมข้อมูล ซึ่งผมชอบมากเพราะได้เรียนรู้สิ่งใหม่ทุกวัน ส่วนที่ยากที่สุดคือการอธิบายให้ทุกคนเข้าใจว่าทำไมต้องเปลี่ยน และเราก็จัดประชุมสั้นทุกสัปดาห์เพื่อเรื่องนี้โดยเฉพาะ',
  japanese: '私は三年前から決済会社で働いていて、チームで古いシステムを少しずつ新しいサービスに移してきました。その結果、お客様からの苦情はおよそ半分に減りました。その後、データチームを率いる機会をいただき、とてもやりがいを感じています。',
  english: 'I have worked at a payments company for the last three years, where our team slowly moved the old system to new services and customer complaints fell by about half. After that I got the chance to lead the data team, which I enjoyed a lot because there was something new to learn every day.',
};

describe('a long answer', () => {
  for (const [language, text] of Object.entries(SPOKEN)) {
    test(`in ${language} is not a loop, whatever part of it one pass covers`, () => {
      const thrownAway = [];
      for (let from = 0; from < text.length; from += 17) {
        for (let to = from + 40; to <= text.length; to += 23) if (looksLikeLoop(text.slice(from, to))) thrownAway.push([from, to]);
      }
      assert.deepEqual(thrownAway, []);
    });
  }

  test('one phrase over and over still is, in every script', () => {
    const phrases = ['Thank you. ', 'you know, ', 'நன்றி. ', 'நான் சொல்கிறேன், ', 'हाँ, ', 'मैं यह कह रहा हूँ, ', 'అవును, ', '谢谢观看。', '对对', '감사합니다. ', 'ご視聴ありがとうございました。', 'Спасибо. ', 'شكرا. ', 'ขอบคุณครับ '];
    for (const p of phrases) for (const times of [16, 20, 30, 60]) assert.equal(looksLikeLoop(p.repeat(times)), true, `${p} x${times}`);
    // Short ones as before.
    for (const p of ['நன்றி. ', 'हाँ, ', 'అవును, ', '谢谢观看。', '감사합니다. ']) assert.equal(looksLikeLoop(p.repeat(6)), true, `${p} x6`);
  });
});

describe('an answer of one character', () => {
  test('is kept in Chinese and Korean, and so is a number', () => {
    for (const said of ['对', '好', '是', '不', '네', '예', '7', ' 对 ']) assert.equal(filterHallucination(said), said.trim());
  });
  test('a cough written as one sign, a letter or a point is not an answer', () => {
    for (const heard of ['嗯', '啊', '어', '음', 'え', 'ん', 'a', 'x', '.', '?', '。']) assert.equal(filterHallucination(heard), '', heard);
  });
});

describe('the speech process that waits for the next meeting', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-gone-'));
  after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const children = [];
  class Child extends EventEmitter {
    constructor() { super(); this.pid = 4000 + children.length; this.stdout = null; this.stderr = null; children.push(this); setImmediate(() => this.emit('message', { type: 'hello' })); }
    postMessage(m) { if (m.type === 'init') setImmediate(() => this.emit('message', { type: 'ready' })); }
    kill() { return true; }
  }
  const load = Module._load;
  Module._load = function (request) {
    if (request === 'electron') {
      return {
        app: { getPath: () => userData, isReady: () => true, isPackaged: false, getVersion: () => '0', getAppPath: () => dist('..'), on() {} },
        utilityProcess: { fork: () => new Child() },
      };
    }
    return load.apply(this, arguments);
  };
  const { modelPreloader } = require(dist('audio/whisper/modelPreloader.js'));
  const MODEL = 'Xenova/whisper-small';
  const until = async (what) => { for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 5)); };
  const warm = async () => {
    modelPreloader.clearRecentFailure(MODEL);
    modelPreloader.preload(MODEL);
    await until(() => modelPreloader.isWarm(MODEL));
    assert.equal(modelPreloader.isWarm(MODEL), true);
    return children.at(-1);
  };

  for (const code of [9, 0]) {
    test(`is forgotten when it ends by itself (code ${code}), and the meeting loads the model`, async () => {
      const child = await warm();
      child.emit('exit', code);
      assert.equal(modelPreloader.isWarm(MODEL), false);
      assert.equal(modelPreloader.takeWarmWorker(MODEL), null);
      // And the next one can be prepared again.
      await warm();
      assert.notEqual(modelPreloader.takeWarmWorker(MODEL), null);
    });
  }
});
