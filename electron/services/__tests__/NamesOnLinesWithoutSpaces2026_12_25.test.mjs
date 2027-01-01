// Who said a line, in languages written without spaces between words (2026-12-25).
//
// 1. A call's names are put on the other side's lines from who was speaking while the
//    line was said, and how long a line took is estimated from its words. A Japanese,
//    Chinese or Thai sentence was one word: its time was the last 1.2 seconds before
//    its text arrived, and with text 1.4 s late that is the next speaker's turn. 59 of
//    60 lines got the other person's name.
// 2. In a room with one microphone the voice with the most words is the user. In those
//    languages it was the voice with the most lines, so a colleague who often said
//    "はい" became the user, and the user a "Speaker 2".
//
// Pure functions, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/services/__tests__/NamesOnLinesWithoutSpaces2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services', p));
const { attributeSpeakers } = dist('meetingDetection/attributeSpeakers.js');
const { splitRoomSpeakers } = dist('meeting/roomSpeakers.js');

const SAID = {
  English: ['I think we should move the release to the second week of March because the tests are not ready', 'That works for me but we need to tell the customer today and send them the new plan'],
  Japanese: ['テストがまだ終わっていないので、リリースは三月の第二週に延ばしたほうがいいと思います', 'それでいいですが、今日中にお客様に連絡して新しい計画を送る必要があります'],
  Chinese: ['我觉得应该把发布时间推迟到三月的第二周，因为测试还没有完成', '我没有意见，不过今天就要告诉客户，并且把新的计划发给他们'],
  Thai: ['ผมคิดว่าเราควรเลื่อนการเปิดตัวไปเป็นสัปดาห์ที่สองของเดือนมีนาคมเพราะการทดสอบยังไม่เสร็จ', 'ตกลงครับแต่เราต้องแจ้งลูกค้าวันนี้และส่งแผนใหม่ให้เขา'],
  Korean: ['테스트가 아직 끝나지 않아서 출시를 삼월 둘째 주로 미루는 게 좋을 것 같습니다', '저는 괜찮습니다만 오늘 안으로 고객에게 연락해서 새로운 계획을 다시 한번 정리해 보내 드려야 할 것 같습니다'],
};

describe('two people taking turns in a call', () => {
  for (const [language, texts] of Object.entries(SAID)) {
    for (const late of [500, 1_400, 2_000]) {
      test(`${language}, text ${late / 1000} s after the last word: every line has its own speaker`, () => {
        const spans = [], lines = [], who = [];
        let at = 1_800_000_000_000;
        for (let i = 0; i < 40; i++) {
          const name = i % 2 ? 'Ben' : 'Ana', end = at + 5_500 + (i * 700) % 1_500;
          spans.push({ name, start: at, end });
          lines.push({ speaker: 'interviewer', text: texts[i % 2], timestamp: end + late });
          who.push(name);
          at = end + 400;
        }
        const { ids, labels } = attributeSpeakers(lines, spans);
        assert.deepEqual(lines.map((_, i) => labels[ids.get(i)]), who);
      });
    }
  }
});

describe('several people around one microphone', () => {
  const room = (long, short) => {
    const lines = [];
    for (let i = 0; i < 12; i++) {
      lines.push({ speaker: 'user', speakerId: 'speaker_0', text: long });
      lines.push({ speaker: 'user', speakerId: 'speaker_1', text: short }, { speaker: 'user', speakerId: 'speaker_1', text: short });
    }
    return splitRoomSpeakers(lines);
  };
  for (const [language, long, short] of [
    ['English', SAID.English[0], 'Yes, I see.'],
    ['Japanese', SAID.Japanese[0], 'はい、そうですね。'],
    ['Chinese', SAID.Chinese[0], '好的，明白。'],
    ['Thai', SAID.Thai[0], 'ครับ ใช่ครับ'],
  ]) {
    test(`${language}: the one who talks most is the user, not the one who nods most`, () => {
      const { transcript } = room(long, short);
      assert.ok(transcript.filter((l) => l.text === long).every((l) => l.speaker === 'user'));
    });
  }
});
