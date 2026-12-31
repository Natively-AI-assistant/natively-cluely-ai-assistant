// The speech provider picked in Settings and the one that listens are the same
// (2026-12-24). With a full disk the choice was kept in memory, but the handler
// stopped before the change: the old provider went on under the new one's name.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, compiled, stub } from './ipcHandlersHarness.mjs';

const changes = [];
const h = loadHandlers({ appState: {
  getIntelligenceManager: () => stub({ getContextEpoch: () => 0 }), processingHelper: { getLLMHelper: () => stub({}) }, getRAGManager: () => null,
  reconfigureSttProvider: async () => { changes.push(cm.getSttProvider()); },
} });
h.start();
const { CredentialsManager } = h.require(compiled('services/CredentialsManager.js'));
const cm = CredentialsManager.getInstance();
const win = h.windowOf(31);
const change = (provider) => win.invoke('set-stt-provider', provider);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
beforeEach(async () => { await change('soniox'); changes.length = 0; h.sends.length = 0; });

test('saved: the new one listens', async () => {
  assert.deepEqual(await change('deepgram'), { success: true });
  assert.deepEqual(changes, ['deepgram']);
});

test('a locked credential store: the old one stays, and the reason names the provider, not a key', async () => {
  cm.keyringUnreadable = true;
  let r; try { r = await change('deepgram'); } finally { cm.keyringUnreadable = false; }
  assert.equal(r.success, false);
  assert.match(r.message, /^Could not save the speech provider: your credential store is unavailable this session/);
  assert.equal(cm.getSttProvider(), 'soniox');
  assert.deepEqual(changes, []);
});

test('a disk that cannot be written: the new one listens until the app is closed, and that is said', async () => {
  const save = cm.saveCredentials; cm.saveCredentials = () => false;
  let r; try { r = await change('deepgram'); } finally { cm.saveCredentials = save; }
  assert.equal(r.success, false);
  assert.match(r.error, /^The speech provider could not be saved to disk/);
  assert.deepEqual(changes, ['deepgram'], 'what Settings shows is what listens');
  assert.equal(cm.getSttProvider(), 'deepgram');
});
