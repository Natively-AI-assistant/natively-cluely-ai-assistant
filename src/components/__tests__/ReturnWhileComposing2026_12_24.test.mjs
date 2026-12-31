// Return confirms the text in an input method for Japanese, Chinese or Korean. Four boxes
// took that Return as "send" and sent a half-written question: the launcher's search, the
// chat over all meetings, the chat about one meeting, and the overlay's chat (2026-12-24).
//
// The same Return, and the Escape that takes composed text back, also ended the editing of a
// title or a name (2026-12-25).
//
// The browser marks such a key press with isComposing, or with the key code 229 alone.

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => {
  code = await bundle(`
    export { default as Search } from './src/components/TopSearchPill';
    export { default as GlobalChat } from './src/components/GlobalChatOverlay';
    export { default as MeetingPage } from './src/components/MeetingDetails';
    export { default as Overlay } from './src/components/NativelyInterface';
    export { default as TextBlock } from './src/components/EditableTextBlock';
    export { NotesHeading } from './src/components/notes/NotesHeading';`);
});

const COMPOSING = [{ isComposing: true, keyCode: 229 }, { keyCode: 229 }];

const never = () => new Promise(() => {});
const meeting = {
  id: 'm1', title: 'Weekly', date: '2026-12-20T10:00:00.000Z', duration: '10:00', summary: '',
  detailedSummary: { overview: 'Overview', keyPoints: ['Point'], actionItems: [] }, transcript: [{ speaker: 'user', text: 'hello', timestamp: 1 }],
};
const searched = [];

const BOXES = {
  "the launcher's search": {
    component: 'Search', box: 'input', sent: () => searched,
    props: { meetings: [], openRequest: 1, onAIQuery: (query) => searched.push(query), onLiteralSearch() {}, onOpenMeeting() {} },
  },
  'the chat over all meetings': {
    component: 'GlobalChat', box: 'input', sent: (app) => app.callsTo('ragQueryGlobal').map(([question]) => question),
    props: { isOpen: true, onClose() {} }, api: { ragQueryGlobal: never },
  },
  'the chat about one meeting': {
    component: 'MeetingPage', box: 'input[placeholder="Ask about this meeting..."]', sent: (app) => app.callsTo('ragQueryMeeting').map(([, question]) => question),
    props: { meeting, onBack() {}, onOpenSettings() {} }, api: { ragQueryMeeting: never },
  },
  "the overlay's chat": {
    component: 'Overlay', box: '[data-testid="overlay-chat-input"]', sent: (app) => app.callsTo('streamGeminiChat').map(([question]) => question),
    props: {}, search: '?window=overlay', api: { streamGeminiChat: never, getDirectAssistEnabled: async () => false },
  },
};

for (const [name, { component, props, api, search, box, sent }] of Object.entries(BOXES)) {
  test(`${name}: the Return that confirms composed text does not send it`, async () => {
    const app = start(code, { api, search });
    await app.show(component, props);
    await app.pass(500);
    await app.type(app.find(box), '会議');
    for (const marked of COMPOSING) await app.press(app.find(box), 'Enter', marked);
    await app.pass(1000);
    assert.deepEqual(sent(app), []);
    assert.equal(app.find(box).value, '会議');

    await app.press(app.find(box), 'Enter', { keyCode: 13 });
    await app.pass(1000);
    assert.deepEqual(sent(app), ['会議'], 'the next Return sends it');
    await app.close();
  });
}

test("the notepad's title: composed text neither ends nor undoes the renaming", async () => {
  const done = [];
  const app = start(code, {});
  await app.show('NotesHeading', {
    info: { title: '会', date: null, people: 0, event: null, attendees: [], selfEmail: null }, fallbackTitle: 'New note', live: false, showChip: false,
    editingTitle: true, titleDraft: '会議', setTitleDraft() {}, onStartTitle() {}, titleFocusBlocked: false, attendeeDraft: '', hookField: null,
    onCommitTitle: () => done.push('kept'), onCancelTitle: () => done.push('undone'),
  });
  const title = () => app.find('textarea');
  for (const marked of COMPOSING) for (const key of ['Enter', 'Escape']) await app.press(title(), key, marked);
  assert.deepEqual(done, []);
  await app.press(title(), 'Enter', { keyCode: 13 });
  await app.press(title(), 'Escape', { keyCode: 27 });
  assert.deepEqual(done, ['kept', 'undone']);
  await app.close();
});

test("a saved meeting's title and lists: composed text neither ends the line nor takes it back", async () => {
  const saved = [];
  let added = 0;
  const app = start(code, {});
  await app.show('TextBlock', { initialValue: '会', onSave: (text) => saved.push(text), autoFocus: true, onEnter: () => { added++; } });
  const line = () => app.find('div').querySelector('div');
  line().innerText = '会議';
  await app.press(line(), 'Escape', COMPOSING[0]);
  assert.equal(line().innerText, '会議');
  // Confirmed, then a new line: that was taken for the double Return that adds an item.
  await app.press(line(), 'Enter', COMPOSING[0]);
  await app.press(line(), 'Enter', { keyCode: 13 });
  assert.equal(added, 0);
  await app.press(line(), 'Enter', { keyCode: 13 });
  assert.deepEqual([added, saved], [1, ['会議']]);
  await app.close();
});

test("a speaker's name: composed text does not end the renaming", async () => {
  const app = start(code, {});
  await app.show('MeetingPage', { meeting: { ...meeting, transcript: [{ speaker: 'interviewer', text: 'hello', timestamp: 1 }] }, onBack() {}, onOpenSettings() {} });
  await app.pass(500);
  await app.click(app.button('Transcript'));
  await app.pass(500);
  await app.click(app.find('[title="Rename speaker"]'));
  await app.pass(500);
  const name = () => app.find('[data-speaker-editor]').querySelector('input');
  await app.type(name(), '田中');
  for (const marked of COMPOSING) for (const key of ['Enter', 'Escape']) await app.press(name(), key, marked);
  assert.equal(name().value, '田中');
  assert.deepEqual(app.callsTo('updateMeetingSpeakerLabels'), []);
  await app.press(name(), 'Enter', { keyCode: 13 });
  assert.deepEqual(app.callsTo('updateMeetingSpeakerLabels'), [['m1', { speaker_1: '田中' }]]);
  await app.close();
});
