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

// Measured on a new user's first start: Get started, and nothing moved for 350 ms while the
// change to the tour, its blurs above all, was built. So it is played once unseen before.
const seen = (el) => { let o = 1; for (let e = el; e?.style; e = e.parentElement) if (e.style.opacity) o *= Number(e.style.opacity); return o; };
const tours = (app) => app.all('h1').filter((h) => h.id === 'tour-title');

test('while the welcome is read, the change to the tour is played unseen, and leaves nothing behind', async () => {
  let toured = 0; const sent = [];
  const app = start(code, { reducedMotion: false, api: { onboardingSetShortcutTour: async () => { toured++; }, funnelTrack: async (...a) => { sent.push(a[1]); } } });
  await app.show('Welcome', { onDone() {} });
  for (let ms = 0; ms < 1300; ms += 50) { await app.pass(50); assert.equal(tours(app).length, 0, `${ms} ms: the welcome's own entrance comes first`); }
  let played = 0;
  for (let ms = 0; ms < 4000; ms += 16) {
    await app.pass(16);
    for (const h of tours(app)) {
      played++;
      assert.ok(seen(h) <= 0.001, `seen: ${seen(h)}`);
      const layer = h.closest('[inert]');
      assert.equal(layer?.getAttribute('aria-hidden'), 'true');
      assert.equal(layer.style.willChange, 'opacity', 'this faint it is only drawn on a layer of its own');
    }
  }
  assert.ok(played > 10 && played < 80, `${played} frames: once, when nothing stood still`);
  assert.equal(app.all('h1').length, 1, 'and it is gone');
  assert.equal(opacity(app, TITLE), 1);
  assert.equal(toured, 0, 'it is no tour: the shortcuts stay as they are');
  assert.deepEqual(sent, [{ stage: 'welcome', action: 'shown' }], 'and nothing is counted');
});

test('Get started in the middle of that: the tour comes, one of it', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Welcome', { onDone() {} });
  for (let ms = 0; ms < 4000 && !tours(app).length; ms += 16) await app.pass(16);
  await app.click(app.all('button').find((b) => !b.closest('[inert]')));
  await app.pass(800);
  assert.equal(tours(app).length, 1); assert.equal(seen(tours(app)[0]), 1);
});

test('the copy under the splash plays nothing', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Drawn');
  for (let ms = 0; ms < 3000; ms += 100) { await app.pass(100); assert.equal(tours(app).length, 0); }
});

test('Get started still brings the tour in', async () => {
  const app = start(code, { reducedMotion: false });
  await app.show('Welcome', { onDone() {} });
  await app.pass(1500);
  await app.click(app.find('button'));
  await app.pass(800);
  assert.equal(app.find(TITLE), null, 'the welcome has left');
});
