// Capture Screen & Ask AI sends its screenshot with the question (user report,
// 2026-12-24, macOS): two of five presses asked "What should I say?" without
// it, one asked nothing at all, and each time it stayed in the tray and rode
// along with the next question. The real overlay on a small fake DOM: what the
// engine is asked, press by press.
import test, { before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from '../../components/__tests__/mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

/** Runs `steps` on a fresh overlay; returns the screenshots of each question, as 'A then B,C'. */
const askedAfter = async (steps) => {
  const calls = { asked: [], recap: [] };
  const call = (list, more) => new Promise((resolve) => { list.push({ resolve, ...more }); });
  const app = start(code, { search: '?window=overlay', api: {
    getDirectAssistEnabled: async () => false, stopLiveAnswer: async () => ({ stoppedThrough: 0 }),
    generateWhatToSay: (_question, paths = []) => call(calls.asked, { paths }), generateRecap: () => call(calls.recap),
  } });
  const asked = () => calls.asked.map((c) => c.paths.join() || 'nothing').join(' then ');
  const picture = (path) => ({ path, preview: `data:,${path}` });
  await app.show('Overlay');
  await steps({
    asked,
    capture: async (path) => { await app.emit('onCaptureAndProcess', picture(path)); await app.pass(100); },
    // The next frame comes before React has drawn the tray, as on a busy computer.
    captureWhenBusy: async (path) => {
      await app.act(() => { app.send('onCaptureAndProcess', picture(path)); mock.timers.tick(20); });
      await app.pass(100);
    },
    key: (action) => app.emit('onGlobalShortcut', { action }),
    ends: async (list, reply) => { await app.act(() => calls[list][0].resolve(reply)); await app.pass(300); },
    removeFromTray: async (path) => {
      const shot = app.all('img').find((img) => img.getAttribute('src') === `data:,${path}`);
      let holder = shot.parentNode;
      while (!holder.querySelector('button')) holder = holder.parentNode;
      await app.click(holder.querySelector('button'));
    },
  });
  const all = asked();
  await app.close();
  return all;
};
const replaced = { answer: null, replaced: true };

test('the question has its screenshot, also when the tray is not drawn yet', async () => {
  assert.equal(await askedAfter((o) => o.capture('A')), 'A');
  assert.equal(await askedAfter((o) => o.captureWhenBusy('A')), 'A');
});

test('a capture during an answer is asked about when that answer is done, or has failed', async () => {
  for (const reply of [{ answer: 'one' }, { answer: null }]) {
    assert.equal(await askedAfter(async (o) => {
      await o.capture('A'); await o.capture('B');
      assert.equal(o.asked(), 'A', 'not into the answer that is being written');
      await o.ends('asked', reply);
    }), 'A then B');
  }
});

test('not when it was removed from the tray meanwhile', async () => {
  assert.equal(await askedAfter(async (o) => {
    await o.capture('A'); await o.capture('B'); await o.removeFromTray('B'); await o.ends('asked', { answer: 'one' });
  }), 'A');
});

test('Stop asks nothing more; a capture after Stop is asked about', async () => {
  const stopped = async (o) => { await o.capture('A'); await o.capture('B'); await o.key('resetCancel'); };
  assert.equal(await askedAfter(async (o) => { await stopped(o); await o.ends('asked', replaced); }), 'A');
  assert.equal(await askedAfter(async (o) => { await stopped(o); await o.capture('C'); await o.ends('asked', replaced); }), 'A then B,C');
});

test('a button pressed after it is answered first: asking would end that answer in the middle', async () => {
  assert.equal(await askedAfter(async (o) => {
    await o.capture('A'); await o.capture('B'); await o.key('recap'); await o.ends('asked', replaced);
    assert.equal(o.asked(), 'A', 'the Recap is being written');
    await o.ends('recap', { summary: 'sum' });
  }), 'A then B');
});
