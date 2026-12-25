// "Running late" on the calendar reminder opens a draft in the launcher. With a saved meeting open, the launcher went
// back to its list and showed nothing: the list had been unmounted, and took the request for an old one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

const now = new Date(2026, 11, 25, 10, 0).getTime();
const meeting = { id: 'm1', title: 'Pricing call', date: new Date(now - 864e5).toISOString(), duration: '30:00', summary: 'x', transcript: [], usage: [], detailedSummary: { overview: 'We spoke about pricing.', actionItems: [], keyPoints: [] } };
const event = { id: 'e1', title: 'Design review', startTime: new Date(now + 12e4).toISOString(), endTime: new Date(now + 36e5).toISOString(), attendees: [{ email: 'ana@example.com', name: 'Ana' }], organizer: { email: 'ana@example.com' } };
const code = await bundle(`export { default as Launcher } from './src/components/Launcher';`);
const props = { onStartMeeting() {}, onOpenSettings() {}, request: null };
const request = (seq) => ({ ...props, request: { kind: 'reminder-draft', event, draftKind: 'running_late', seq } });

test('the draft opens over the list and over a saved meeting, and does not come back once closed', async () => {
  const app = start(code, { now, api: { getRecentMeetings: async () => [meeting], getMeetingDetails: async () => meeting, assistGetSender: async () => ({ name: 'Me', email: 'me@example.com', google: false }) } });
  const page = () => !!app.find('[data-page="details"]');
  const draft = () => /Design review/.test(app.window.document.body.textContent) && /ana@example\.com/.test(app.window.document.body.textContent);
  const openMeeting = async () => { await app.click(app.all('div').filter((d) => d.textContent.includes('Pricing call') && String(d.className).includes('group relative')).at(-1)); await app.pass(900); };
  const closeDraft = async () => { await app.click(app.all('button').find((b) => b.getAttribute('aria-label') === 'Close')); await app.pass(200); };

  await app.show('Launcher', props); await app.pass(600);
  await app.show('Launcher', request(7)); await app.pass(600);
  assert.equal(draft(), true, 'over the list');
  await closeDraft(); assert.equal(draft(), false);

  await openMeeting(); assert.equal(page(), true);
  await app.show('Launcher', request(8)); await app.pass(1500);
  assert.equal(page(), false); assert.equal(draft(), true, 'over a saved meeting');
  await closeDraft();

  await openMeeting(); assert.equal(page(), true);
  await app.press(app.window.document.body, 'Escape'); await app.pass(1500);
  assert.equal(page(), false); assert.equal(draft(), false, 'closed is closed');
  await app.close();
});
