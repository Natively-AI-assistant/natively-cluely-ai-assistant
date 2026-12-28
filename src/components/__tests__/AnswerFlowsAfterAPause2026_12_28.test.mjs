// Movements of the overlay that were not the designed ones (2026-12-28).
//
// - An answer whose model paused for a moment came back as a lump: the pause was
//   counted as time to show text in (400 characters a second), so everything that
//   arrived after it was on screen in one frame. The pacing itself says the
//   opposite: a burst is paced the same, however long the silence before it was.
// - The pill came in on the curve it leaves on, slow first and then at once,
//   beside a panel and a button that come in on the designed one.
//
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

test('after a pause the answer flows on at its pace, not in one lump', async () => {
  const app = start(code, { search: '?window=overlay', reducedMotion: false, api: { getDirectAssistEnabled: async () => false, streamGeminiChat: () => new Promise(() => {}) } });
  await app.show('Overlay');
  await app.pass(100);
  const input = () => app.find('[data-testid="overlay-chat-input"]');
  await app.type(input(), 'question'); await app.press(input(), 'Enter'); await app.pass(50);
  const { clientRequestId } = app.callsTo('streamGeminiChat').at(-1)[3];
  await app.emit('onGeminiStreamStarted', { streamId: 1, clientRequestId });
  const token = (text) => app.emit('onGeminiStreamToken', text, { streamId: 1 });
  const shown = () => app.all('[data-msg-id]').at(-1).textContent.length;

  await token('The first words of it');
  await app.pass(400);
  const beforePause = shown();
  assert.ok(beforePause >= 20, `all of the first piece is up: ${beforePause}`);

  await app.pass(1500); // the model thinks
  await token(' and then a long piece that arrives at once'.repeat(12));
  await app.pass(34); // two frames
  assert.ok(shown() - beforePause <= 40, `two frames after the pause ${shown() - beforePause} characters came up at once`);
  await app.pass(2500);
  assert.ok(shown() >= beforePause + 500, 'and all of it is up soon after');
});

test('the pill comes in on the curve of the panel and the button beside it', () => {
  const aux = readFileSync(new URL('../OverlayAuxWindows.tsx', import.meta.url), 'utf8');
  const pill = aux.slice(aux.indexOf('fades\n          with the shell'), aux.indexOf('<TopPill'));
  assert.ok(pill.length > 0);
  assert.match(pill, /transition: OVERLAY_FADE\(state\.expanded === false\)/);
  assert.match(aux.slice(aux.indexOf('export function OverlayToggleWindow')), /transition: OVERLAY_FADE\(state\.expanded === false\)/);
  assert.match(aux, /const OVERLAY_FADE = \(out: boolean\) => out\s*\? 'opacity 0\.22s cubic-bezier\(0\.32, 0, 0\.67, 0\)'\s*: 'opacity 0\.34s cubic-bezier\(0\.23, 1, 0\.32, 1\)';/);
});
