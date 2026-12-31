// The notepad window stays open from one meeting to the next. Until 2026-12-24 what came late
// went to whatever was on the page by then: the rest of a closed answer into the next question,
// a rewritten page's notes and title onto another meeting, a title typed for one meeting saved on
// the next. A saved meeting said "Today", and every audio level drew the whole window again.
//
// The real window on a stand-in DOM (without its editor); the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

const stub = {
  'DiagramAwareMarkdown$': `export const DiagramAwareMarkdown = ({ text }) => <div>{text}</div>;`,
  'NotesEditor$': `import React from 'react'; export const NotesEditor = React.forwardRef(() => null); export default NotesEditor;`,
};
const later = () => { const d = {}; d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject })); return d; };
const row = (id, title, extra = {}) => ({
  id, title, date: '2026-11-03T15:30:00', summaryStatus: 'completed', surface: 'notepad', transcript: [],
  detailedSummary: { schemaVersion: 3, overview: `Overview of ${title}.`, tldr: [], mode: { selectedModeName: 'General' } }, ...extra,
});

/** @param state what main says the page is on; `rows` the saved meetings. */
async function openNotepad({ state = { phase: 'live', text: '', meetingId: null }, rows = {}, api = {}, platform } = {}) {
  const asked = [];
  const app = await loadReal(`export { default as NotesWindow } from './src/components/NotesWindow';`, { stub, platform, api: {
    liveNotesGetState: async () => state,
    liveNotesMeetingInfo: async () => ({ live: true, title: 'Weekly sync', people: 0, attendees: [] }),
    getMeetingDetails: async (id) => rows[id] ?? null,
    modesGetAll: async () => [],
    getMeetingAudioCapture: async () => ({ withoutAudio: false }),
    getTranscriptionPaused: async () => false,
    streamGeminiChat: (question, _images, _context, options) => { const reply = later(); asked.push({ question, options, ...reply }); return reply.promise; },
    ragQueryMeeting: (id, question) => { const reply = later(); asked.push({ id, question, ...reply }); return reply.promise; },
    stealthTapStart: async () => {},
    stealthTapAvailable: async () => true,
    stealthTapShouldAutoEngage: async () => true,
    ...api,
  } });
  const page = await app.mount(app.NotesWindow, {});
  await app.settle(120);
  const press = async (el) => { await app.act(async () => { el.dispatchEvent(new app.win.MouseEvent('mousedown', { bubbles: true, cancelable: true })); }); };
  return {
    app, page, asked, press,
    /** Main puts another meeting on the page, or ends or starts one. */
    onPage: async (next) => { await app.emit('onLiveNotesState', next); await app.settle(60); },
    async ask(question) {
      const box = app.find('input', 'Ask anything');
      await press(box);
      await app.type(box, question);
      await app.act(async () => { box.closest('form').dispatchEvent(new app.win.CustomEvent('submit')); });
      await app.settle();
    },
    closeAnswers: () => app.click(app.body.querySelectorAll('button').filter((b) => b.getAttribute('aria-label') === 'Close').at(-1)),
    /** The questions on the page, each with what stands under it. */
    answers: () => app.body.querySelectorAll('.np-arrive').map((el) => [el.querySelector('p').textContent, (el.querySelector('.np-md') ?? el.querySelectorAll('p')[1]).textContent.trim()]),
    /** The title being typed, or [the heading]. */
    title: () => app.find('textarea', 'Meeting title')?.value ?? `[${app.body.querySelector('h1')?.textContent}]`,
    /** Keys that come through the keyboard hook. */
    async typeByHook(text) {
      await app.emit('onStealthTapState', { active: true, target: 'notes' });
      for (const chars of text) await app.emit('onStealthKeyCaptured', { keyCode: 0, chars, flags: 0, isKeyDown: true });
      await app.settle();
    },
  };
}

describe('an answer goes under its own question', () => {
  test('what is left of a closed answer does not reach the next question', async () => {
    const { app, page, asked, ask, closeAnswers, answers } = await openNotepad();
    await ask('What is the budget?');
    await app.emit('onGeminiStreamStarted', { streamId: 7, clientRequestId: asked[0].options.clientRequestId });
    await app.emit('onGeminiStreamToken', 'The budget is', { streamId: 7 });
    assert.deepEqual(answers(), [['What is the budget?', 'The budget is']]);
    await closeAnswers();
    assert.equal(app.callsTo('cancelChatStream').length, 1, 'main stops writing it');

    await ask('Who owns hiring?');
    await app.emit('onGeminiStreamToken', ' 40k', { streamId: 7 });
    await app.emit('onGeminiStreamStarted', { streamId: 8, clientRequestId: asked[1].options.clientRequestId });
    await app.emit('onGeminiStreamToken', 'Bob does', { streamId: 8 });
    await app.emit('onGeminiStreamDone', { streamId: 7, finalText: 'The budget is 40k.' });
    asked[0].resolve(null);
    await app.settle(350); // the first one's clean-up
    assert.deepEqual(answers(), [['Who owns hiring?', 'Bob does']]);
    await app.emit('onGeminiStreamError', 'late failure of the first', { streamId: 7 });
    await app.emit('onGeminiStreamDone', { streamId: 8, finalText: 'Bob does.' });
    assert.deepEqual(answers(), [['Who owns hiring?', 'Bob does.']]);
    assert.equal(app.callsTo('cancelChatStream').length, 1);
    await page.unmount();
  });

  test('the same for a finished meeting, and only its own search is stopped', async () => {
    const { app, page, asked, ask, closeAnswers, answers } = await openNotepad({ state: { phase: 'ended', text: '', meetingId: 'm1' }, rows: { m1: row('m1', 'Planning') } });
    await ask('What is the budget?');
    await app.emit('onRAGStreamChunk', { meetingId: 'm1', chunk: 'The budget' });
    await closeAnswers();
    assert.deepEqual(app.callsTo('ragCancelQuery'), [[{ meetingId: 'm1' }]]);
    await ask('Who owns hiring?');
    asked[0].resolve({ success: true });
    await app.settle();
    assert.deepEqual(answers(), [['Who owns hiring?', 'Thinking']], 'the end of the first is not the end of the second');
    await app.emit('onRAGStreamChunk', { meetingId: 'm1', chunk: 'Bob does.' });
    await app.emit('onRAGStreamComplete', { meetingId: 'm1' });
    assert.deepEqual(answers(), [['Who owns hiring?', 'Bob does.']]);
    await closeAnswers();
    assert.equal(app.callsTo('ragCancelQuery').length, 1, 'a finished answer has nothing to stop');
    await page.unmount();
  });

  test('a suggestion closed while it runs leaves the next one alone', async () => {
    const helpers = [];
    const { app, page, press, closeAnswers, answers } = await openNotepad({ api: { generateLiveHelper: (action) => { const reply = later(); helpers.push({ action, ...reply }); return reply.promise; } } });
    await press(app.find('input', 'Ask anything'));
    await app.click(app.find('button', 'What did I miss'));
    await closeAnswers();
    await app.click(app.find('button', 'Make me sound smart'));
    assert.deepEqual(helpers.map((h) => h.action), ['catch_me_up', 'sound_smart']);
    helpers[0].resolve({ text: 'You missed the budget.' });
    await app.settle();
    assert.deepEqual(answers(), [['Make me sound smart', 'Thinking']]);
    helpers[1].resolve({ text: 'Ask about the budget.' });
    await app.settle();
    assert.deepEqual(answers(), [['Make me sound smart', 'Ask about the budget.']]);
    await page.unmount();
  });
});

describe('a page belongs to one meeting', () => {
  const rows = { a: row('a', 'Salary review'), b: row('b', 'Client kickoff') };

  test('a page that is loaded late does not name or fill another meeting\'s page', async () => {
    const lateA = later();
    const { app, page, onPage, title } = await openNotepad({
      state: { phase: 'ended', text: '', meetingId: 'a' }, api: { getMeetingDetails: (id) => (id === 'a' ? lateA.promise : Promise.resolve(rows.b)) },
    });
    await onPage({ phase: 'ended', meetingId: 'b', text: '' });
    lateA.resolve(rows.a);
    await app.settle();
    assert.equal(title(), '[Client kickoff]');
    assert.match(app.body.textContent, /Overview of Client kickoff/);
    assert.doesNotMatch(app.body.textContent, /Salary/);
    await page.unmount();
  });

  for (const platform of ['darwin', 'win32']) for (const [next, broadcast] of [['another saved meeting is opened', { phase: 'ended', meetingId: 'b', text: '' }], ['a new meeting starts', { phase: 'live', meetingId: null, text: '' }]]) {
    test(`a title typed without focus is saved on its own meeting when ${next} (${platform})`, async () => {
      const { app, page, press, onPage, typeByHook, title } = await openNotepad({ state: { phase: 'ended', text: '', meetingId: 'a' }, rows, platform });
      await press(app.body.querySelector('h1'));
      await typeByHook('!');
      assert.equal(title(), 'Salary review!');
      await onPage(broadcast);
      assert.notEqual(title(), 'Salary review!', 'the field is closed');
      await press(app.find('input', 'Ask anything'));
      assert.deepEqual(app.callsTo('updateMeetingTitle'), [['a', 'Salary review!']]);
      assert.deepEqual(app.callsTo('liveNotesSetTitle'), []);
      await page.unmount();
    });
  }

  test('a title being typed at Stop stays open and is saved on the meeting that ended', async () => {
    const { app, page, press, onPage, typeByHook, title } = await openNotepad({ rows: { m1: row('m1', 'Processing...', { detailedSummary: null, summaryStatus: 'queued' }) } });
    await press(app.body.querySelector('h1'));
    await typeByHook('!');
    await onPage({ phase: 'ended', meetingId: 'm1' });
    assert.equal(title(), 'Weekly sync!');
    await app.emit('onStealthKeyCaptured', { keyCode: 36, chars: '\r', flags: 0, isKeyDown: true });
    await app.settle();
    assert.deepEqual(app.callsTo('updateMeetingTitle'), [['m1', 'Weekly sync!']]);
    assert.deepEqual(app.callsTo('liveNotesSetTitle'), []);
    await page.unmount();
  });

  test('a click into the title while the notes are written does not name the meeting "Processing..."', async () => {
    const { app, page, press, onPage, title } = await openNotepad({ rows: { m1: row('m1', 'Processing...', { detailedSummary: null, summaryStatus: 'queued' }) } });
    await onPage({ phase: 'ended', meetingId: 'm1' });
    assert.equal(title(), '[Processing...]');
    await press(app.body.querySelector('h1'));
    assert.equal(title(), 'Weekly sync', 'the field has the meeting\'s own title');
    await press(app.find('input', 'Ask anything')); // leaves the field
    assert.deepEqual(app.callsTo('updateMeetingTitle'), []);
    await page.unmount();
  });
});

test('a saved meeting shows its own day, a running one Today', async () => {
  const event = { id: 'e1', title: 'Planning', startTime: '2026-11-03T15:30:00', endTime: '2026-11-03T16:00:00', attendees: [{ email: 'x@y.co' }] };
  const today = new Date().toISOString();
  const { app, page, onPage } = await openNotepad({ state: { phase: 'ended', text: '', meetingId: 'a' }, rows: { a: row('a', 'Planning', { calendarEvent: event }), now: row('now', 'Just now', { date: today }) } });
  const chip = () => app.body.querySelector('.np-chip').textContent;
  const day = new Date('2026-11-03T15:30:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date().getFullYear() === 2026 ? {} : { year: 'numeric' }) });
  assert.equal(chip(), `${day}1`, 'and one person');
  await app.click(app.body.querySelector('.np-chip'));
  assert.match(app.body.textContent, new RegExp(`${day} · `));
  assert.doesNotMatch(app.body.textContent, /Today/);
  await onPage({ phase: 'ended', meetingId: 'now', text: '' });
  assert.equal(chip(), 'Today');
  await onPage({ phase: 'live', meetingId: null, text: '' });
  assert.equal(chip(), 'Today');
  await page.unmount();
});

test('a new meeting starts with no pictures', async () => {
  const { app, page, onPage } = await openNotepad({ api: { liveNotesAttachImage: async () => ({ count: 2 }) } });
  const menu = async () => { await app.click(app.find('button', 'More')); return app.body.querySelectorAll('[role=menuitem]').find((b) => /image/i.test(b.textContent)); };
  await app.click(await menu());
  assert.equal((await menu()).textContent.trim(), 'Attach image (2 added)');
  await app.click(app.find('button', 'More'));
  await onPage({ phase: 'ended', meetingId: 'm1' });
  await onPage({ phase: 'live', meetingId: null, text: '' });
  assert.equal((await menu()).textContent.trim(), 'Attach image');
  await page.unmount();
});

test('an audio level moves the bars and draws nothing else again', async () => {
  globalThis.headingDraws = 0;
  const app = await loadReal(`export { default as NotesWindow } from './src/components/NotesWindow';`, {
    stub: { ...stub, 'notes/NotesHeading$': `export const NotesHeading = () => { globalThis.headingDraws += 1; return null; };` },
    api: { liveNotesGetState: async () => ({ phase: 'live', text: '', meetingId: null }), liveNotesMeetingInfo: async () => null },
  });
  const page = await app.mount(app.NotesWindow, {});
  await app.settle(120);
  const bars = () => app.body.querySelector('.notes-listening-bars');
  assert.equal(bars().className.includes('notes-level'), false);
  const before = globalThis.headingDraws;
  for (const level of [0.2, 0.1, 0.3]) await app.emit('onMeetingAudioLevel', level);
  assert.equal(bars().className.includes('notes-level'), true);
  assert.equal(globalThis.headingDraws, before, 'the window itself was not drawn');
  await page.unmount();
  assert.equal(app.listenerCount('onMeetingAudioLevel'), 0);
});
