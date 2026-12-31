// Three small faults of the review of 2026-12-24, each run through its handler.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { loadHandlers, compiled, sleep, stub } from './ipcHandlersHarness.mjs';

const calls = [];
const did = (name) => (...args) => { calls.push([name, ...args]); };
const llm = stub({ setFluxionConfig: did('fluxion') });
const im = stub({ getContextEpoch: () => 0, clearSessionContext: did('clearSessionContext'), supersedeLiveAnswers: did('supersedeLiveAnswers') });
const h = loadHandlers({
  appState: { getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, getRAGManager: () => null, applyAutoAnswerThresholds: did('thresholds') },
});
h.start();
const { CredentialsManager } = h.require(compiled('services/CredentialsManager.js'));
const cm = CredentialsManager.getInstance();
const win = h.windowOf(81);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
beforeEach(() => { calls.length = 0; h.sends.length = 0; });

test('a Fluxion key that was removed while it was being checked is not given back to the AI client', async () => {
  // Fluxion, answering each request after 40 ms: this key may use /v1/messages only.
  const asked = [];
  https.request = (options, onResponse) => {
    const path = options.path ?? options.pathname;
    asked.push(path);
    const request = Object.assign(new EventEmitter(), { write: () => true, setTimeout: () => request, destroy: () => request, abort: () => {} });
    request.end = () => setTimeout(() => {
      const [statusCode, body] = /models/.test(path) ? [200, { data: [{ id: 'claude-sonnet-5-6' }] }] : /messages/.test(path) ? [200, {}] : [403, { error: 'group' }];
      onResponse(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { statusCode, headers: { 'content-type': 'application/json' } }));
    }, 40);
    return request;
  };
  assert.equal((await win.invoke('set-fluxion-config', { apiKey: 'made-up-first-key' })).success, true);
  assert.equal((await win.invoke('set-fluxion-config', { apiKey: '' })).success, true);
  calls.length = 0;
  for (let i = 0; i < 100 && !asked.some((path) => /messages/.test(path)); i++) await sleep(10);
  await sleep(120);
  assert.ok(asked.some((path) => /messages/.test(path)), 'the check of the first key ran to its end');
  assert.deepEqual(calls.filter(([name]) => name === 'fluxion'), [], 'the removed key stays removed');
  assert.ok(!cm.getFluxionApiKey());
});

test('the system version in a report is the one the system gives', { skip: process.platform !== 'darwin' }, async () => {
  const real = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
  const ours = process.getSystemVersion;
  process.getSystemVersion ??= () => real; // Electron's; plain node has none
  try { assert.equal(await win.invoke('get-os-version'), `macOS ${real.split('.')[0]}`); } finally { process.getSystemVersion = ours; }
});

test('deleting the mode in use does what switching to no mode does; deleting another does not', async () => {
  const later = new Date(Date.now() + 3_600_000).toISOString();
  cm.setTrialToken('made-up-trial', later, new Date().toISOString());
  const { ModesManager } = h.require(compiled('services/ModesManager.js'));
  const modes = ModesManager.getInstance();
  const first = (await win.invoke('modes:create', { name: 'First', templateType: 'technical-interview' })).mode;
  const second = (await win.invoke('modes:create', { name: 'Second', templateType: 'sales' })).mode;
  assert.ok(first?.id && second?.id, 'two modes to work with');
  assert.equal((await win.invoke('modes:set-active', first.id)).success, true);

  calls.length = 0; h.sends.length = 0;
  assert.equal((await win.invoke('modes:delete', second.id)).success, true);
  assert.deepEqual(h.sends.filter((s) => s.channel === 'mode-changed'), [], 'the mode in use is still in use');
  assert.equal(modes.getStoredActiveMode()?.id, first.id);

  assert.equal((await win.invoke('modes:delete', first.id)).success, true);
  assert.equal(modes.getStoredActiveMode(), null);
  assert.deepEqual(h.sends.filter((s) => s.channel === 'mode-changed').map((s) => s.data.id), [null], 'the windows are told');
  assert.ok(calls.some(([name]) => name === 'clearSessionContext'), 'its context goes');
  assert.ok(calls.some(([name]) => name === 'supersedeLiveAnswers'), 'its running answers stop');
  assert.ok(calls.some(([name, type]) => name === 'thresholds' && type === null), 'its Auto Answer thresholds go');
});
