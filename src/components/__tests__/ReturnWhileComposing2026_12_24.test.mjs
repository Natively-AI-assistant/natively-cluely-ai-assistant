// Return confirms the text in an input method for Japanese, Chinese or Korean. Four boxes
// took that Return as "send" and sent a half-written question: the launcher's search, the
// chat over all meetings, the chat about one meeting, and the overlay's chat (2026-12-24).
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
    export { default as Overlay } from './src/components/NativelyInterface';`);
});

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
    await app.press(app.find(box), 'Enter', { isComposing: true, keyCode: 229 });
    await app.press(app.find(box), 'Enter', { keyCode: 229 });
    await app.pass(1000);
    assert.deepEqual(sent(app), []);
    assert.equal(app.find(box).value, '会議');

    await app.press(app.find(box), 'Enter', { keyCode: 13 });
    await app.pass(1000);
    assert.deepEqual(sent(app), ['会議'], 'the next Return sends it');
    await app.close();
  });
}
