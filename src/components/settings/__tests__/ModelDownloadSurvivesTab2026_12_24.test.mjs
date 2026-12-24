// 2026-12-24: start the download of a local embedding or reranker model, open another
// Settings tab and come back: the row said "Download" again, without progress or Cancel, and
// pressing it was refused as "already downloading". The download went on in the main process;
// only the page, which is unmounted with its tab, had forgotten it.
//
// The real pages run here on a stand-in DOM; the test plays the main process.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

const MODEL = { id: 'some-model', name: 'Some Model', runtime: 'onnx', repo: 'x/y', params: '30M', note: '', bytes: 100_000_000, dimensions: 384, license: { spdx: 'MIT', url: 'https://example.com' }, acknowledged: true, supported: true, activatable: true, selected: false, bytesOnDisk: 0 };

const PAGES = [
  { component: 'EmbeddingSettings', list: 'listLocalEmbeddingModels', install: 'installLocalEmbeddingModel', cancel: 'cancelLocalEmbeddingModel', progress: 'onLocalEmbeddingModelProgress', api: {
    getEmbeddingStatus: async () => ({ active: { configured: true, provider: 'local' }, configured: { mode: 'auto' }, acknowledged: true }),
    getEmbeddingProviders: async () => [],
  } },
  { component: 'RerankerSettings', list: 'listLocalRerankerModels', install: 'installLocalRerankerModel', cancel: 'cancelLocalRerankerModel', progress: 'onLocalRerankerModelProgress', api: {
    listExtensions: async () => ({ available: true, extensions: [] }),
  } },
];

for (const page of PAGES) {
  describe(page.component, () => {
    /** The page with a download running at 40 %, left and opened again. */
    async function reopened() {
      const main = { state: 'not-installed', end: null };
      const app = await loadReal(`export { ${page.component} } from './src/components/settings/${page.component}';`, { api: {
        ...page.api,
        [page.list]: async () => ({ models: [{ ...MODEL, state: main.state }], selectedId: 'built-in', builtInSelected: true }),
        [page.install]: () => new Promise((end) => { main.end = end; }),
        [page.cancel]: async () => { main.end({ success: false, error: 'cancelled' }); return { success: true }; },
      } });
      const open = async () => { const p = await app.mount(app[page.component], {}); await app.settle(150); return p; };
      const first = await open();
      await app.click(app.find('button', 'Download'));
      await app.emit(page.progress, { id: MODEL.id, fraction: 0.4, currentFile: 'model.onnx', phase: 'downloading' });
      assert.match(app.body.textContent, /40% · model\.onnx/);
      await first.unmount();
      const second = await open();
      return { app, main, second, open, offers: () => ['Download', 'Cancel', 'Use'].filter((label) => app.find('button', label)) };
    }

    test('a page that is opened again shows the download that is running, to its end', async () => {
      const { app, main, second, offers } = await reopened();
      assert.deepEqual(offers(), ['Cancel']);
      await app.emit(page.progress, { id: MODEL.id, fraction: 0.6, currentFile: 'model.onnx', phase: 'downloading' });
      assert.match(app.body.textContent, /60% · model\.onnx/);

      main.state = 'installed';
      main.end({ success: true });
      await app.settle(150);
      assert.deepEqual(offers(), ['Use']);
      assert.equal(app.callsTo(page.install).length, 1);
      await second.unmount();
    });

    test('it can be cancelled there, and says why it failed', async () => {
      const cancelled = await reopened();
      await cancelled.app.click(cancelled.app.find('button', 'Cancel'), 150);
      assert.deepEqual(cancelled.offers(), ['Download']);
      await cancelled.second.unmount();

      const failed = await reopened();
      failed.main.end({ success: false, error: 'download_failed', message: 'The disk is full.' });
      await failed.app.settle(150);
      assert.match(failed.app.body.textContent, /The disk is full\./);
      await failed.second.unmount();
      const third = await failed.open();
      assert.deepEqual(failed.offers(), ['Download'], 'a download that has ended is not picked up again');
      await third.unmount();
    });
  });
}
