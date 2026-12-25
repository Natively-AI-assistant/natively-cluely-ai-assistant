// The worker itself (service-worker.ts) on a stand-in `chrome`, `fetch` and
// WebSocket: how many sockets a wake opens, which window's page is captured,
// what the tab list holds, and how long the search for the desktop takes.
// Run: node --test src/__tests__/worker-glue.test.mjs  (after build:test)
import { test } from 'node:test';
import assert from 'node:assert/strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const event = () => {
  const listeners = [];
  return { addListener: (f) => listeners.push(f), fire: (...args) => listeners.forEach((f) => f(...args)) };
};
let copies = 0;

/**
 * A worker just loaded. `windows`: [{ id, type, tabs: [{ id, url, title, active }] }];
 * `front` = the last focused; `storageMs` = how long reading the storage takes.
 */
async function wake({ windows = [], front, pairing = { port: 4123, token: 't'.repeat(32) }, livePort = 4123, refusedMs = 0, storageMs = 2 } = {}) {
  const state = { front, sockets: [], probes: [], captured: [] };
  const area = (values) => ({
    get: async (key) => {
      const found = key in values ? { [key]: structuredClone(values[key]) } : {};
      await sleep(storageMs);
      return found;
    },
    set: async (more) => { Object.assign(values, structuredClone(more)); },
    remove: async (key) => { delete values[key]; },
  });
  const tabs = () => windows.flatMap((w) => w.tabs.map((t) => ({ ...t, windowId: w.id })));
  const known = (w, types) => (types ?? ['normal', 'popup']).includes(w.type ?? 'normal');
  const withTabs = (w) => w && { id: w.id, type: w.type ?? 'normal', tabs: tabs().filter((t) => t.windowId === w.id) };
  globalThis.chrome = {
    runtime: { id: 'x', onMessage: event(), onStartup: event(), onInstalled: event(), getURL: (p) => p },
    storage: { local: area(pairing ? { pairing } : {}), session: area({}) },
    alarms: { create() {}, onAlarm: event() },
    tabs: {
      onActivated: event(), onUpdated: event(), onRemoved: event(), onReplaced: event(),
      get: async (id) => tabs().find((t) => t.id === id),
      query: async (q) => tabs().filter((t) => (q.active === undefined || !!t.active === q.active) && (q.windowId === undefined || t.windowId === q.windowId)),
      sendMessage: async (id) => { state.captured.push(id); return { ok: true, result: { text: 'page text', title: 'x' } }; },
    },
    windows: {
      WINDOW_ID_NONE: -1, onFocusChanged: event(),
      getLastFocused: async (q) => withTabs([windows.find((w) => w.id === state.front), ...windows].find((w) => w && known(w, q?.windowTypes))),
      getAll: async (q) => windows.filter((w) => known(w, q?.windowTypes)).map(withTabs),
    },
    scripting: { executeScript: async () => [], getRegisteredContentScripts: async () => [] },
    permissions: { contains: async () => false, onAdded: event(), onRemoved: event() },
    action: { onClicked: event(), setIcon: async () => {}, setBadgeText: async () => {}, setTitle: async () => {} },
    offscreen: { createDocument: async () => {} },
  };
  globalThis.fetch = async (url) => {
    const { port, pathname } = new URL(url);
    if (pathname === '/healthz') state.probes.push(Number(port));
    if (Number(port) !== livePort) { await sleep(refusedMs); throw new TypeError('Failed to fetch'); }
    await sleep(2);
    return { status: 200, json: async () => ({ ok: true, success: true }) };
  };
  globalThis.WebSocket = class {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0;
    sent = [];
    constructor() { state.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.readyState = 3; this.onclose?.(); }
    ask(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  };
  copies += 1;
  await import(`../../dist-test/service-worker.js?copy=${copies}`);
  return { chrome: globalThis.chrome, state };
}

const page = (id, url, title = `Tab ${id}`) => ({ id, url, title, active: true });
const TWO = () => [
  { id: 1, tabs: [page(11, 'https://leetcode.com/problems/two-sum/')] },
  { id: 2, tabs: [page(21, 'https://dashboard.example.com/live')] },
];
/** The tab the desktop's hotkey captures. */
async function hotkey(state) {
  state.captured.length = 0;
  state.sockets.at(-1).ask({ type: 'capture-dom', reqId: `r${Math.random()}` });
  await sleep(40);
  return state.captured[0];
}

test('a wake opens one socket, and that one says hello', async () => {
  const { chrome, state } = await wake({ windows: TWO(), front: 1 });
  chrome.tabs.onActivated.fire({ tabId: 11, windowId: 1 }); // the event that woke it
  chrome.windows.onFocusChanged.fire(1);
  await sleep(60);
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(state.sockets[0].sent.map((m) => m.type), ['hello']);
});

test('after pairing it connects, also when an attempt from before is still under way', async () => {
  const { chrome, state } = await wake({ pairing: null, storageMs: 40 });
  let answer;
  chrome.runtime.onMessage.fire({ type: 'pair', value: `4123:${'n'.repeat(32)}` }, {}, (r) => { answer = r; });
  await sleep(200);
  assert.deepEqual(answer, { kind: 'success' });
  assert.equal(state.sockets.length, 1);
});

test('the search for the desktop takes one round of refusals, not twelve', async () => {
  const { state } = await wake({ livePort: 4130, refusedMs: 100 });
  await sleep(260);
  assert.equal(state.sockets.length, 1, `after 260 ms: ${state.probes.join()}`);
  assert.equal(new Set(state.probes).size, state.probes.length, 'no port is asked twice');
});

test('a page of another window that loads by itself is not the page captured', async () => {
  const windows = TWO();
  const { chrome, state } = await wake({ windows, front: 1 });
  await sleep(40);
  chrome.windows.onFocusChanged.fire(1);
  await sleep(10);
  assert.equal(await hotkey(state), 11);
  chrome.tabs.onUpdated.fire(21, { status: 'complete' }, { ...windows[1].tabs[0], windowId: 2 });
  await sleep(10);
  assert.equal(await hotkey(state), 11);
  state.front = 2;
  chrome.windows.onFocusChanged.fire(2);
  await sleep(10);
  assert.equal(await hotkey(state), 21, 'and once the user goes there it is');
});

test('a page in a window without tabs is captured when the user is in it', async () => {
  for (const type of ['popup', 'app']) {
    const { chrome, state } = await wake({ windows: [TWO()[0], { id: 3, type, tabs: [page(31, 'https://tests.example.com/session/9')] }], front: 3 });
    await sleep(40);
    chrome.windows.onFocusChanged.fire(3);
    await sleep(10);
    assert.equal(await hotkey(state), 31, type);
  }
});

test('a call in its own window is not captured in place of the page beside it', async () => {
  for (const type of ['popup', 'app']) {
    for (const url of ['https://meet.google.com/abc-defg-hij', 'https://teams.microsoft.com/v2/', 'https://app.zoom.us/wc/81234567890/join']) {
      const { chrome, state } = await wake({ windows: [TWO()[0], { id: 3, type, tabs: [page(31, url)] }], front: 1 });
      await sleep(40);
      chrome.windows.onFocusChanged.fire(1);
      await sleep(10);
      state.front = 3; // clicks into the call
      chrome.windows.onFocusChanged.fire(3);
      await sleep(10);
      assert.equal(await hotkey(state), 11, `${type}, ${url}`);
      const realNow = Date.now;
      Date.now = () => realNow() + 20 * 60_000;
      try { assert.equal(await hotkey(state), 11, `${type}, ${url}, twenty minutes later`); } finally { Date.now = realNow; }
    }
  }
});

test('a call is captured when it is all there is, or a tab of the window the user is in', async () => {
  const only = await wake({ windows: [{ id: 3, type: 'app', tabs: [page(31, 'https://meet.google.com/abc-defg-hij')] }], front: 3 });
  await sleep(40);
  assert.equal(await hotkey(only.state), 31);
  // A problem pasted into the chat of a call in an ordinary window: as before.
  const { chrome, state } = await wake({ windows: [TWO()[0], { id: 2, tabs: [page(21, 'https://meet.google.com/abc-defg-hij')] }], front: 2 });
  await sleep(40);
  chrome.windows.onFocusChanged.fire(2);
  await sleep(10);
  assert.equal(await hotkey(state), 21);
});

test('the tab list stays short, also with a document in an address', async () => {
  const windows = [{ id: 1, tabs: [page(11, `https://play.example.com/#code/${'A'.repeat(300_000)}`), ...Array.from({ length: 200 }, (_, i) => page(100 + i, `https://example.com/${i}`))] }];
  const { state } = await wake({ windows, front: 1 });
  await sleep(40);
  state.sockets[0].ask({ type: 'list-tabs', reqId: 'l1' });
  await sleep(20);
  const reply = state.sockets[0].sent.find((m) => m.type === 'tabs');
  assert.equal(reply.tabs.length, 201);
  assert.ok(JSON.stringify(reply).length < 65_536, `${JSON.stringify(reply).length} characters`);
});
