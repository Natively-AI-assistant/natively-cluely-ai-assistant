// An aside about the speaker's own life with the opener put another way ("Sorry, that ping was my language app. I'm learning Italian ...").
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SmallTalkAside2_2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { isSmallTalk, smallTalkNote, SMALL_TALK_NOTE } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/smallTalk.js')).href);

test('asides with a comma, "before that", "first" or "excuse the" openers and a life event are small talk', () => {
  for (const q of [
    "Sorry, that ping was my language app. I'm learning Italian for a trip in May, and so far I can order a coffee and apologise.",
    'Before that, a bit of news: after four years on the waiting list, I finally got an allotment garden plot. My first broad beans went in on Sunday.',
    "Forgive me if I look tired. My book club met last night: we finally finished a nine hundred page novel. It took us four months.",
    'First, try this bread with our new oil. I baked it myself this morning: the first loaf of my life that actually rose.',
    "Sorry I was so quiet last week. My cousin got married in Tainan: three days of banquets. I don't need to eat again until April.",
    "Excuse the drilling in the background. We're redoing our bathroom, and the tiler starts at seven every morning, today included.",
  ]) assert.equal(isSmallTalk(q), true, q);
  assert.equal(smallTalkNote({ question: "Sorry, that ping was my language app. I'm learning Italian.", heard: true }), SMALL_TALK_NOTE);
});
test('apologies about hearing, repeating, the screen, work words or a question are not small talk', () => {
  for (const q of [
    "Sorry, I didn't catch the budget figure.", "Sorry, could you repeat that? I'm still on mute.", 'Sorry, my camera froze. Can you share your screen again?',
    'Sorry, I am going on a bit, but it helps to say it all out loud, because nobody has asked me to describe the whole menu problem.',
    "Sorry, what did the invoice say? I missed it.", 'First, the deadline: we move the launch to Friday.', 'Before that, what is the price for the large pack?',
  ]) assert.equal(isSmallTalk(q), false, q);
});
test('the switch turns the new path off', () => {
  process.env.NATIVELY_SMALL_TALK_ASIDE2 = '0';
  try { assert.equal(isSmallTalk("Sorry, that ping was my language app. I'm learning Italian for a trip in May."), false); } finally { delete process.env.NATIVELY_SMALL_TALK_ASIDE2; }
});
