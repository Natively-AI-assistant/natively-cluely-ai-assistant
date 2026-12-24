// 2026-12-24: the overlay's model picker never listed the models of an Ollama that was started
// after the picker's window was made, or a model pulled later: the window is reused for the
// app's whole life, and nothing announces a change in Ollama.
//
// The real picker window runs here on a stand-in DOM; the test plays the main process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from './mountRealFixture.mjs';

/** The picker window, with `ollama()` as Ollama's answer. */
async function openPicker(ollama, creds = {}) {
  const app = await loadReal(`export { default as ModelSelectorWindow } from './src/components/ModelSelectorWindow';`, { api: {
    getStoredCredentials: async () => ({ hasNativelyKey: true, ...creds }),
    getCloudFetchedModels: async () => ({ models: {} }),
    getCustomProviders: async () => [],
    getAvailableOllamaModels: async () => ollama(),
    antigravityModels: async () => ({ models: [] }),
    getCurrentLlmConfig: async () => ({ modelId: 'natively' }),
    getVisionModelStates: async () => ({ states: {} }),
  } });
  const page = await app.mount(app.ModelSelectorWindow);
  await app.settle(100);
  return {
    app, page,
    rows: () => app.body.querySelectorAll('button').map((el) => el.textContent.trim()).filter(Boolean),
    async show() { await app.emit('onModelSelectorShown'); await app.settle(100); },
  };
}

test('an Ollama that is started later is listed the next time the picker opens', async () => {
  let models = [];
  const { page, rows, show } = await openPicker(() => models);
  assert.deepEqual(rows(), ['Natively API']);
  models = ['llama3:latest'];
  await show();
  assert.deepEqual(rows(), ['Natively API', 'llama3:latest']);
  models = ['llama3:latest', 'qwen2.5:7b'];
  await show();
  assert.deepEqual(rows(), ['Natively API', 'llama3:latest', 'qwen2.5:7b']);
  await page.unmount();
});

test('an Ollama that does not answer keeps its rows, and nothing new reads nothing again', async () => {
  let answer = () => ['llama3:latest'];
  const { app, page, rows, show } = await openPicker(() => answer());
  for (const next of [() => ['llama3:latest'], () => [], () => { throw new Error('busy'); }]) {
    answer = next;
    await show();
    assert.deepEqual(rows(), ['Natively API', 'llama3:latest']);
  }
  assert.equal(app.callsTo('getStoredCredentials').length, 1, 'the list was built once');
  await page.unmount();
});

test('Ollama switched off in Settings stays out of the list', async () => {
  let models = [];
  const { page, rows, show } = await openPicker(() => models, { disabledProviders: ['ollama'] });
  models = ['llama3:latest'];
  await show();
  assert.deepEqual(rows(), ['Natively API']);
  await page.unmount();
});
