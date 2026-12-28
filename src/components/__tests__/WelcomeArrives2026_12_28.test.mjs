// The first screen a new user sees comes in the way it was designed (2026-12-28).
//
// - Its left column has a staggered entrance (the mark, the title, the button one
//   after another). `initial={false}`, meant for the stage around it, also reached
//   everything inside the stage, so the column simply stood there.
// - The right-hand plate did move in, but from the moment the splash began to leave:
//   the black still covered the window then, and most of it was over unseen.
//
// The real welcome runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';
import { LIFT, EXIT_MS } from '../startup/splashTimeline.ts';

let code;
before(async () => {
  code = await bundle(`
    import { createElement } from 'react';
    import { MotionConfig } from 'framer-motion';
    import { WelcomeFlow } from './src/components/onboarding/WelcomeFlow';
    export { WelcomeFlow as Welcome };
    export const Drawn = () => createElement(MotionConfig, { skipAnimations: true }, createElement(WelcomeFlow, { drawOnly: true, onDone() {} }));
  `);
});
const opacity = (app, selector) => { const v = app.find(selector).style.opacity; return v === '' || v == null ? 1 : Number(v); };
const MARK = 'img[alt="Natively"]', TITLE = '#welcome-title', LINK = 'a[class~="hover:underline"]';

test('the welcome waits for the black to lift, then comes in one after another', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Welcome', { onDone() {} });
  await app.pass(LIFT.at - 40);
  assert.deepEqual([MARK, TITLE, LINK].map((s) => opacity(app, s)), [0, 0, 0], 'nothing moves while the black still covers it');

  await app.pass(200);
  const [mark, title, link] = [MARK, TITLE, LINK].map((s) => opacity(app, s));
  assert.ok(mark > title && title > link, `one after another: ${mark} ${title} ${link}`);
  assert.ok(mark > 0.3 && mark < 1, `and seen on the way: ${mark} when the black is lifting (gone at ${EXIT_MS} ms)`);

  await app.pass(1000);
  assert.deepEqual([MARK, TITLE, LINK].map((s) => opacity(app, s)), [1, 1, 1]);
});

test('the copy drawn under the splash is the welcome at rest', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Drawn');
  await app.pass(50);
  assert.deepEqual([MARK, TITLE, LINK].map((s) => opacity(app, s)), [1, 1, 1]);
});

test('Get started still brings the tour in', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Welcome', { onDone() {} });
  await app.pass(1500);
  await app.click(app.find('button'));
  await app.pass(800);
  assert.equal(app.find(TITLE), null, 'the welcome has left');
});
