// 2026-12-24: when the mode was switched while the notepad's Ask was answering, no other
// question could be asked in that window again. Main stops the answers of the old mode and
// returns without a done or an error event, so the answer went on "streaming" for good, and
// Ask takes one question at a time.
//
// The real notepad runs here on a stand-in DOM (without its editor); the test plays the main
// process: it ends each call to streamGeminiChat, and sends the stream's events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

const stub = {
  'DiagramAwareMarkdown$': `export const DiagramAwareMarkdown = ({ text }) => <div>{text}</div>;`,
  'NotesEditor$': `import React from 'react'; export const NotesEditor = React.forwardRef(() => null); export default NotesEditor;`,
};

async function openNotepad() {
  const calls = [];
  const app = await loadReal(`export { default as NotesWindow } from './src/components/NotesWindow';`, { stub, api: {
    liveNotesGetState: async () => ({ phase: 'live', text: 'my notes', meetingId: null }),
    liveNotesMeetingInfo: async () => ({ live: true, title: 'Standup', people: 2, attendees: [] }),
    getMeetingAudioCapture: async () => ({ withoutAudio: false }),
    getTranscriptionPaused: async () => false,
    streamGeminiChat: (question) => new Promise((reply, fail) => { calls.push({ question, reply, fail }); }),
  } });
  const page = await app.mount(app.NotesWindow, {});
  await app.settle(200);
  return {
    app, page, calls,
    async ask(question) {
      const box = app.find('input', 'Ask anything');
      await app.act(async () => { box.dispatchEvent(new app.win.MouseEvent('mousedown')); });
      await app.type(box, question);
      await app.act(async () => { box.closest('form').dispatchEvent(new app.win.CustomEvent('submit')); });
      await app.settle();
    },
    shows: (text) => app.body.textContent.includes(text),
  };
}

for (const [how, streamed] of [['half an answer', 'The first half of'], ['nothing yet', '']]) {
  test(`a stopped answer (${how}) lets the next question through`, async () => {
    const { app, page, calls, ask, shows } = await openNotepad();
    await ask('What did they ask me?');
    if (streamed) await app.emit('onGeminiStreamToken', streamed);
    calls[0].reply(null); // no done, no error
    await app.settle(400);
    assert.equal(shows('The first half of'), !!streamed, 'what was written stays');
    assert.equal(shows('get an answer'), !streamed, 'or it says that there is none');

    await ask('And the deadline?');
    assert.deepEqual(calls.map((c) => c.question), ['What did they ask me?', 'And the deadline?']);
    await app.emit('onGeminiStreamToken', 'On Friday.');
    assert.equal(shows('On Friday.'), true);
    await page.unmount();
  });
}

test('a final text that lands just after the reply is still taken', async () => {
  const { app, page, calls, ask, shows } = await openNotepad();
  await ask('What did they ask me?');
  await app.emit('onGeminiStreamToken', 'A first wording.');
  calls[0].reply(null);
  await app.settle(20);
  await app.emit('onGeminiStreamDone', { finalText: 'The corrected wording.' });
  await app.settle(400);
  assert.equal(shows('The corrected wording.'), true);
  assert.equal(shows('A first wording.'), false);
  await page.unmount();
});

test('the end of one answer does not touch the next one, asked at once', async () => {
  const { app, page, calls, ask, shows } = await openNotepad();
  await ask('What did they ask me?');
  await app.emit('onGeminiStreamDone', { finalText: 'The price.' });
  calls[0].reply(null);
  await ask('And the deadline?');
  await app.settle(400); // the first one's clean-up is due in between
  assert.equal(shows('get an answer'), false, 'the second one is still being answered');
  await app.emit('onGeminiStreamToken', 'On Friday.');
  assert.equal(shows('On Friday.'), true);
  await page.unmount();
});
