// "Show the guide again" starts a second run of the guide in the same overlay window. What the
// first run heard still counted there, so the guide pressed What to answer by itself as soon as
// that step came up, before anyone had said a word (until 2026-12-24).
//
// The real hook and the real guide rules; the test plays the main process. Same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal, wait } from './mountRealFixture.mjs';

const FILM_MS = 300;

test('each run of the guide waits for its own first words, and presses What to answer once', async () => {
  let app;
  let state = null;
  const send = async (event) => { state = app.reduceGuide(state ?? app.emptyGuideState(), event, Date.now()); await app.emit('onGuideChanged', state); };
  app = await loadReal(`
    import { useOverlayGuide } from './src/components/guide/OverlayGuide';
    export { emptyGuideState, reduceGuide, GUIDE_DONE_HOLD_MS } from './src/lib/onboarding/firstRunGuide.mjs';
    export const Guide = ({ press }) => <div>{useOverlayGuide({ whatToAnswer: press }).node}</div>;
  `, {
    stub: { 'lib/demoVideoUrl$': `export const DEMO_FILM_ANSWER_AFTER_MS = ${FILM_MS}; export const DEMO_FILM_QUIET_MS = 60000; export const DEMO_VIDEO_URL = 'https://heynatively.com/demo';` },
    api: { guideGet: async () => state, guideDispatch: async (event) => { await wait(); await send(event); }, getKeybinds: async () => [] },
  });
  let presses = 0;
  const page = await app.mount(app.Guide, { press: () => { presses += 1; } });
  const stepShown = () => app.body.querySelector('[data-guide-strip]')?.getAttribute('data-guide-strip') ?? null;
  const next = () => app.settle(app.GUIDE_DONE_HOLD_MS + 100); // the finished step stays a moment, marked done
  const words = () => app.emit('onNativeAudioTranscript', { text: 'Tell me about yourself' });

  await send({ type: 'restart' });
  await send({ type: 'meeting_started', surface: 'overlay' });
  await next();
  assert.equal(stepShown(), 'overlay');
  await words();
  await app.settle(FILM_MS + 100);
  await next();
  assert.deepEqual([stepShown(), presses], ['answer', 1], 'the question was heard: the guide goes on and presses it');
  await send({ type: 'answer_shown' });
  await next();
  await send({ type: 'skip' });
  await app.settle(300);
  assert.equal(stepShown(), null);

  await send({ type: 'restart' });
  await send({ type: 'meeting_started', surface: 'overlay' }); // at once: this window never sees step 1
  await next();
  await send({ type: 'overlay_next' });
  await next();
  await app.settle(FILM_MS + 100);
  assert.equal(stepShown(), 'answer');
  assert.equal(presses, 1, 'nobody has spoken in this run');
  assert.match(app.body.textContent, /Play any interview video, or ask a question out loud/, 'and it says how to get a question');
  await words();
  await app.settle(FILM_MS + 100);
  assert.equal(presses, 2);
  await app.settle(FILM_MS + 100);
  assert.equal(presses, 2, 'once');
  await page.unmount();
});
