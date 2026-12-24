// electron/rag/__tests__/MeetingSearchEndsWithItsReader2026_12_24.test.mjs
//
// Review 2026-12-24, asking about a meeting (its page, the launcher's search, a
// spoken question during the meeting). Shared by macOS and Windows.
//   - Stop, or a newer question, left the provider writing the whole answer.
//   - A provider that fell silent for 15 s ended the stream like a finished one:
//     an empty card when no word had come (the live question never went on to
//     the normal chat), half an answer that looked complete when some had.

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const originalLoad = Module._load;
let RAGManager;
let CODA;

before(() => {
  Module._load = function (request, ...rest) {
    if (request === 'electron') {
      return { app: { isReady: () => true, isPackaged: false, getPath: () => '/nowhere', getAppPath: () => repoRoot, getName: () => 'natively-test', getVersion: () => '0.0.0-test', on() {} }, BrowserWindow: { getAllWindows: () => [] } };
    }
    return originalLoad.call(this, request, ...rest);
  };
  ({ RAGManager, RAG_STREAM_INCOMPLETE_CODA: CODA } = require(path.join(repoRoot, 'dist-electron/electron/rag/RAGManager.js')));
});
after(() => { Module._load = originalLoad; });

/** The two searches over a retriever that found something, and a model that is a script. */
function search(model) {
  const seen = {};
  const manager = Object.create(RAGManager.prototype);
  const context = { chunks: [{}], formattedContext: 'THEM: we ship on Friday', intent: 'open_question' };
  Object.assign(manager, {
    liveIndexer: { getActiveMeetingId: () => 'live' },
    vectorStore: { hasEmbeddings: () => true },
    retriever: { detectIntent: () => 'open_question', retrieve: async () => context, retrieveGlobal: async () => context },
    llmHelper: {
      streamChatWithGemini(_prompt, _images, _context, _skip, signal, outcome) {
        seen.signal = signal;
        seen.outcome = outcome;
        return model(signal, outcome);
      },
    },
  });
  return { manager, seen };
}
const WAYS = [
  ['one meeting', (m, signal) => m.queryMeeting('live', 'When do we ship?', signal)],
  ['all meetings', (m, signal) => m.queryGlobal('When do we ship?', signal)],
];
const silence = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

for (const [label, ask] of WAYS) {
  test(`${label}: Stop ends the provider's call at once, also between two words`, async () => {
    const { manager, seen } = search(async function* (signal) { yield 'We ship '; await silence(signal); });
    const user = new AbortController();
    let text = '';
    const done = (async () => { for await (const c of ask(manager, user.signal)) text += c; })();
    await settle();
    assert.equal(text, 'We ship ');
    assert.equal(seen.signal.aborted, false);
    user.abort();
    await done.catch((e) => assert.equal(e.name, 'AbortError'));
    assert.equal(seen.signal.aborted, true);
    assert.equal(text, 'We ship ', 'and a stopped answer gets no "incomplete" line');
  });

  test(`${label}: a reader that leaves ends the call too`, async () => {
    const { manager, seen } = search(async function* () { while (true) yield 'word '; });
    for await (const _ of ask(manager)) break;
    assert.equal(seen.signal.aborted, true);
  });

  test(`${label}: silence before the first word is a failure, not an empty answer`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { manager, seen } = search(async function* (signal) { await silence(signal); });
      const words = [];
      const done = (async () => { for await (const c of ask(manager)) words.push(c); })().then(() => null, (e) => e);
      await settle();
      mock.timers.tick(15_000);
      const error = await done;
      assert.match(String(error?.message), /did not answer within 15 seconds/);
      assert.deepEqual(words, []);
      assert.equal(seen.signal.aborted, true, 'and the silent call is given up');
    } finally { mock.timers.reset(); }
  });

  test(`${label}: silence half way marks the answer as cut off`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const { manager, seen } = search(async function* (signal) { yield 'We ship on'; await silence(signal); });
      let text = '';
      const done = (async () => { for await (const c of ask(manager)) text += c; })();
      await settle();
      mock.timers.tick(15_000);
      await done;
      assert.equal(text, `We ship on${CODA}`);
      assert.equal(seen.signal.aborted, true);
    } finally { mock.timers.reset(); }
  });

  test(`${label}: a whole answer stays as it is, a capped one still says so`, async () => {
    const whole = search(async function* () { yield 'We ship '; yield 'on Friday.'; });
    let text = '';
    for await (const c of ask(whole.manager)) text += c;
    assert.equal(text, 'We ship on Friday.');

    const capped = search(async function* (_signal, outcome) { yield 'We ship'; outcome.incomplete = true; });
    text = '';
    for await (const c of ask(capped.manager)) text += c;
    assert.equal(text, `We ship${CODA}`);
  });
}

test('a question that was already stopped asks nobody', async () => {
  const { manager, seen } = search(async function* () { yield 'x'; });
  const user = new AbortController();
  user.abort();
  for await (const _ of manager.queryGlobal('q', user.signal)) assert.fail('nothing to read');
  assert.equal(seen.signal, undefined);
});
