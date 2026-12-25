// The follow-up email travels inside a link, and Windows opens no link over 2,081 characters:
// about 280 words, or 50 in Hindi or Chinese, where every letter takes nine. "Send with Gmail",
// Outlook and the mail app opened nothing for a longer one and said nothing (until 2026-12-25).
// The real meeting page on a stand-in DOM, with main answering as on Windows and on macOS.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as MeetingPage } from './src/components/MeetingDetails';`); });
const LONG = `Hi Priya,\n\n${Array.from({ length: 40 }, (_, i) => `- Point ${i + 1}: the launch moves to the 18th, the billing fix goes first.`).join('\n')}\n\nBest,\nEvin`;
const HINDI = 'नमस्ते प्रिया, हमने तय किया कि लॉन्च 18 तारीख को होगा और पहले बिलिंग की समस्या ठीक करेंगे। आपका धन्यवाद।';
const SHORT = 'Hi Priya,\n\nthe launch moves to the 18th.\n\nBest,\nEvin';
const COPIED = 'The email is too long to fill in, so it was copied. Paste it into the message.';

/** The page with its follow-up sheet open. `limit`: the longest link this system opens. */
async function sheet(body, { limit, platform, copies = true }) {
  const opened = [], copied = [];
  const link = (url) => { if (url.length > limit) return false; opened.push(url); return true; };
  const app = start(code, { platform, api: {
    openExternal: async (url) => ({ ok: link(url) }),
    openMailto: async ({ to, subject, body: text }) => ({ success: link(`mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`) }),
    clipboardWriteText: async (text) => { if (copies) copied.push(text); return { success: copies }; },
    getCalendarStatus: async () => ({ connected: true, email: 'me@example.com' }),
  } });
  if (!copies) app.window.navigator.clipboard.writeText = async () => { throw new Error('not allowed'); };
  await app.show('MeetingPage', { onBack() {}, onOpenSettings() {}, meeting: {
    id: 'm1', title: 'Launch sync', date: '2026-12-24T10:00:00Z', duration: '30:00', summary: '', transcript: [], usage: [],
    calendarEvent: { attendees: [{ email: 'priya@example.com', name: 'Priya' }] },
    detailedSummary: { overview: 'The launch moves.', keyPoints: ['Billing first'], actionItems: [], followUpDraft: { subject: 'Launch follow-up', body } },
  } });
  const all = (selector) => [...app.window.document.body.querySelectorAll(selector)];
  const press = async (text) => {
    const button = all('button').findLast((b) => b.textContent.trim().startsWith(text) || b.getAttribute('aria-label') === text);
    assert.ok(button, `no button "${text}"`);
    await app.click(button);
    await app.pass(600);
  };
  await press('Follow-up email');
  return { close: app.close, opened, copied, press, note: () => all('[role="alert"]').map((n) => n.textContent).join(' ') };
}
const bodyOf = (url) => new URL(url).searchParams.get('body') ?? '';

for (const [platform, limit] of [['win32', 2081], ['darwin', Infinity]]) describe(platform, () => {
  for (const [name, text] of [['a long English email', LONG], ['a Hindi one of 100 letters', HINDI.repeat(3)]]) {
    test(`${name} reaches the mail window`, async () => {
      const s = await sheet(text, { platform, limit });
      await s.press('Send with Gmail');
      assert.equal(s.opened.length, 1, 'one window');
      assert.match(s.opened[0], /^https:\/\/mail\.google\.com\/mail\/\?.*to=priya%40example\.com&su=Launch%20follow-up/);
      if (platform === 'win32') {
        assert.equal(bodyOf(s.opened[0]), '');
        assert.deepEqual(s.copied, [text], 'the whole email is on the clipboard');
        assert.equal(s.note(), COPIED);
      } else {
        assert.equal(bodyOf(s.opened[0]), text);
        assert.deepEqual([s.copied, s.note()], [[], '']);
      }
      await s.close();
    });
  }

  test('Outlook and the mail app do the same', async () => {
    const s = await sheet(LONG, { platform, limit });
    for (const [i, name] of ['Outlook', platform === 'win32' ? 'Mail app' : 'Mail'].entries()) {
      await s.press('Other ways to send');
      await s.press(name);
      assert.equal(s.opened.length, i + 1, name);
      assert.equal(bodyOf(s.opened[i]), platform === 'win32' ? '' : LONG);
      assert.equal(s.note(), platform === 'win32' ? COPIED : '');
    }
    await s.close();
  });

  test('a short email is filled in as before, and nothing is copied', async () => {
    const s = await sheet(SHORT, { platform, limit });
    await s.press('Send with Gmail');
    assert.equal(bodyOf(s.opened[0]), SHORT);
    assert.deepEqual([s.opened.length, s.copied, s.note()], [1, [], '']);
    await s.close();
  });
});

test('when nothing opens at all, or nothing can be copied, the sheet says so', async () => {
  const none = await sheet(SHORT, { platform: 'win32', limit: 0 });
  await none.press('Send with Gmail');
  assert.deepEqual([none.opened, none.copied, none.note()], [[], [SHORT], 'No mail app opened. The email is on your clipboard instead.']);
  await none.close();
  const locked = await sheet(LONG, { platform: 'win32', limit: 2081, copies: false });
  await locked.press('Send with Gmail');
  assert.equal(locked.note(), 'Could not copy. Select the text and copy it instead.');
  await locked.close();
});
