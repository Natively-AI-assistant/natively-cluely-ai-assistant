// The interviewer's voice out of the user's loudspeakers, in Japanese, Chinese and Thai (micEchoGuard), 2026-12-25.
//
// A microphone line that repeats what the interviewer just said is not the user. Its words were cut at spaces:
// a line in Japanese or Chinese was one word, "too short to tell", so with an own speech key every question of
// the interviewer was also written down as the user's. There an answer can repeat the question but for its end
// ("火曜日でいいですか", "火曜日でいいです"): that stays the user's. Pure module, no platform branch, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/audio', file));
const { MicEchoGuard, MIC_ECHO_WINDOW_MS } = built('micEchoGuard.js');
const { isCoveredByLive, repeatsLiveText } = built('sttGapRecovery.js');

// [the interviewer, the microphone, is it echo]
const LINES = {
  Japanese: [
    ['もう少し短くしてもらえますか？', 'もう少し短くしてもらえますか', true],
    ['前の会社ではどのような仕事を担当していましたか？', '会社ではどんな仕事を担当していましたか', true],
    ['それでは始めましょう。まず自己紹介をお願いします。', 'まず自己紹介をお願いします', true],
    ['来週の火曜日で大丈夫ですか？', '来週の火曜日で大丈夫です', false],
    ['三年間の経験がありますか', 'はい、三年間の経験があります。', false],
    ['前の会社では営業を担当していたのですか？', '前の会社では営業を担当していました', false],
    ['そうですね、では次の質問に進みましょう。', 'そうですね', false],
    ['前の会社ではどのような仕事を担当していましたか？', '主に在庫管理のシステムを作っていました。', false],
  ],
  Chinese: [
    ['你能说得短一点吗？', '你能说得短一点吗', true],
    ['我们开始吧。请先介绍一下你自己。', '请先介绍一下你自己', true],
    ['你有三年的管理经验吗？', '我有三年的管理经验', false],
    ['你在上一家公司负责销售吗', '对，我在上一家公司负责销售。', false],
    ['好的，谢谢你的回答。', '好的，谢谢', false],
    ['你在上一家公司主要负责什么工作？', '主要是做库存管理系统。', false],
  ],
  Thai: [
    ['ช่วยอธิบายให้สั้นลงหน่อยได้ไหมครับ', 'ช่วยอธิบายให้สั้นลงหน่อยได้ไหมครับ', true],
    ['คุณรับผิดชอบงานอะไรบ้างในบริษัทก่อนหน้านี้', 'รับผิดชอบงานอะไรบ้างในบริษัทก่อนหน้านี้', true],
    ['คุณมีประสบการณ์สามปีใช่ไหมครับ', 'ผมมีประสบการณ์สามปี', false],
    ['วันอังคารหน้าตอนบ่ายสามโมงสะดวกไหมครับ', 'วันอังคารหน้าตอนบ่ายสามโมงสะดวกครับ', false],
    ['ขอบคุณมากครับ เริ่มกันเลย', 'ขอบคุณมากครับ', false],
  ],
  // As before.
  English: [
    ['Can you make that shorter?', 'can you make that shorter', true],
    ['How would you design a rate limiter?', 'So how would I design a rate limiter', false],
    ['Thank you.', 'Thank you', false],
  ],
  // A name in another script does not make it a text of that script: with one Japanese word in an English
  // question the whole of it had to be repeated sign by sign.
  'English and German with a name in another script': [
    ['Is the office in 東京 open on Monday?', 'is the office in 東京 open on monday', true],
    ['Have you worked with the team in 上海 before?', 'have you worked with the team in 上海 before', true],
    ['So, what did you do for the team in 上海 last year?', 'what did you do for the team in 上海', true],
    ['Wie lange waren Sie bei 楽天 in der Entwicklung?', 'wie lange waren sie bei 楽天 in der entwicklung', true],
    ['Did you work with the team in กรุงเทพ last year?', 'did you work with the team in กรุงเทพ last year', true],
    ['Did you work with the team in กรุงเทพ last year?', 'yes, I led the team in กรุงเทพ for two years', false],
  ],
  'Japanese with an English word': [
    ['Kubernetesを使った経験はありますか？', 'Kubernetesを使った経験はありますか', true],
    ['Kubernetesを使った経験はありますか？', 'Kubernetesは使ったことがありません', false],
  ],
  Hindi: [
    ['आपने पिछली कंपनी में क्या काम किया था?', 'पिछली कंपनी में क्या काम किया था', true],
    ['आपने पिछली कंपनी में क्या काम किया था?', 'मैंने गोदाम का सॉफ़्टवेयर बनाया था', false],
  ],
};
for (const [language, lines] of Object.entries(LINES)) {
  test(`${language}: the interviewer's voice is told from the user's`, () => {
    for (const [interviewer, microphone, echo] of lines) {
      const guard = new MicEchoGuard();
      guard.noteInterviewer(interviewer, true, 1_000);
      assert.equal(guard.isEcho(microphone, 2_000), echo, `${interviewer} -> ${microphone}`);
      assert.equal(guard.isEcho(microphone, 1_000 + MIC_ECHO_WINDOW_MS + 1), false, 'too late to be echo');
      const early = new MicEchoGuard();
      early.noteInterviewer(interviewer, false, 1_000);
      assert.equal(early.isEcho(microphone, 2_000), echo, 'before the interviewer\'s line is final');
    }
  });
}

test('a recovered line is known when most of it was heard, also without spaces', () => {
  // The line the provider still handed out after a drop, and the same audio read again.
  const heard = ['はい。前の会社ではどんな仕事を担当していましたか。', '你在上一家公司主要负责什么工作？'];
  assert.ok(isCoveredByLive('前の会社ではどのような仕事を担当していましたか', heard));
  assert.ok(isCoveredByLive('在上一家公司主要是负责什么工作', heard));
  assert.ok(!isCoveredByLive('次の質問は給料の希望についてです', heard));
  assert.ok(!isCoveredByLive('你为什么想离开现在的公司', heard));
  // The hand-back after a failover: a question with one new word is a new question.
  assert.ok(repeatsLiveText('前の会社ではどんな仕事を担当していましたか', heard));
  assert.ok(!repeatsLiveText('次の会社ではどんな仕事を担当していましたか', heard));
});
