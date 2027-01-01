// "Usage statistics" off means Google too (2026-12-25).
//
// The switch says "Sends which features are used and how often. Never what you
// say, see or type." Off, it stopped the reports to our own server; every window
// went on loading gtag.js and sending events to Google Analytics. And with it on,
// a model's name went out also when the user had given it: the company's own
// gateway, an Ollama model, an endpoint.
//
// The service runs against a fake page. No platform branch: the same on macOS
// and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const OPT_OUT = 'ga-disable-G-494RMJ2G6E';

/** A window of its own: what it loaded, and what it sent. */
async function page() {
  const storage = new Map();
  const loaded = [];
  globalThis.window = globalThis;
  globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
  globalThis.document = { createElement: () => ({}), head: { appendChild: (el) => loaded.push(el.src) } };
  for (const k of ['gtag', 'dataLayer', OPT_OUT]) delete globalThis[k];
  const { analytics, reportableModel } = await import(`../analytics.service.ts?${Math.random()}`);
  const sent = () => (globalThis.dataLayer ?? []).map((a) => [...a]).filter((a) => a[0] === 'event');
  return { analytics, reportableModel, loaded, sent };
}
const yes = async () => true;
const no = async () => false;

test('switched off: nothing is loaded from Google and nothing is sent', async () => {
  const { analytics, loaded, sent } = await page();
  assert.equal(await analytics.startAnalytics(no, no), false);
  analytics.trackAppOpen();
  analytics.trackMeetingStarted();
  // Undetectable switched on and off again starts nothing either.
  analytics.setUndetectable(true);
  analytics.setUndetectable(false);
  analytics.initAnalytics();
  assert.deepEqual(loaded, []);
  assert.deepEqual(sent(), []);
  assert.equal(globalThis[OPT_OUT], true);
});

test('a switch that cannot be read counts as off', async () => {
  const { analytics, loaded } = await page();
  assert.equal(await analytics.startAnalytics(no, async () => { throw new Error('ipc down'); }), false);
  assert.deepEqual(loaded, []);
});

test('switched off while the window is open: it stops, and starts again when it is switched on', async () => {
  const { analytics, loaded, sent } = await page();
  assert.equal(await analytics.startAnalytics(no, yes), true);
  analytics.trackMeetingStarted();
  assert.equal(sent().length, 1);
  analytics.setStatisticsOff(true);
  analytics.trackMeetingEnded();
  analytics.trackAppClose();
  assert.equal(sent().length, 1);
  assert.equal(globalThis[OPT_OUT], true, 'and a loaded gtag.js is told to be quiet');
  analytics.setStatisticsOff(false);
  analytics.trackMeetingStarted();
  assert.equal(sent().length, 2);
  assert.equal(globalThis[OPT_OUT], false);
  assert.equal(loaded.length, 1);
});

test('switched on in a window that opened with it off: it starts then', async () => {
  const { analytics, loaded } = await page();
  await analytics.startAnalytics(no, no);
  analytics.setStatisticsOff(false);
  assert.equal(loaded.length, 1);
});

test('and never while the app is undetectable', async () => {
  const { analytics, loaded, sent } = await page();
  await analytics.startAnalytics(yes, no);
  analytics.setStatisticsOff(false);
  analytics.trackMeetingStarted();
  assert.deepEqual([loaded, sent()], [[], []]);
  assert.equal(globalThis[OPT_OUT], true);
});

test('a model name the user may have typed is not told', async () => {
  const { analytics, reportableModel, sent } = await page();
  for (const [name, told] of [
    ['litellm/acme-hr-screening', 'litellm'], ['ninerouter/vip', 'ninerouter'], ['ollama-acme-hr:latest', 'ollama'],
    ['7f8b0c0e-1b1a-4e0e-9f55-0d8c5a1b2c3d', 'custom'],
    ['natively', 'natively'], ['gemini-3.8-flash', 'gemini-3.8-flash'], ['openai/gpt-oss-120b', 'openai/gpt-oss-120b'], ['openrouter/anthropic/claude-sonnet-5', 'openrouter/anthropic/claude-sonnet-5'],
  ]) assert.equal(reportableModel(name), told, name);
  await analytics.startAnalytics(no, yes);
  analytics.trackModelUsed({ model_name: 'litellm/acme-hr-screening', provider_type: 'cloud', latency_ms: 5 });
  assert.equal(sent()[0][2].model_name, 'litellm');
});

test('every window hears of the switch', () => {
  const read = (file) => fs.readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf8');
  assert.match(read('src/hooks/useAnalyticsSession.ts'), /onUsageStatisticsChanged\?\.\(\(on\) => analytics\.setStatisticsOff\(!on\)\)/);
  assert.match(read('electron/preload.ts'), /ipcRenderer\.on\('usage-statistics-changed', subscription\)/);
  const ipc = read('electron/ipcHandlers.ts');
  const handler = ipc.slice(ipc.indexOf("safeHandle('set-usage-statistics'"), ipc.indexOf("safeHandle('get-stealth-shortcut-guard'"));
  assert.match(handler, /BrowserWindow\.getAllWindows\(\)\) if \(!win\.isDestroyed\(\)\) win\.webContents\.send\('usage-statistics-changed', enabled\);/);
  assert.ok(handler.indexOf("error: 'settings_store_degraded'") < handler.indexOf('usage-statistics-changed'), 'only once it is saved');
});
