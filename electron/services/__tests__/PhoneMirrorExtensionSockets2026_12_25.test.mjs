// The browser extension's sockets, over the REAL PhoneMirrorService (compiled
// bundle + a real `ws` client):
//   - a socket opened with the extension's token is never a phone, also before
//     (or without) its `hello`: a browser waking the extension opens two, and the
//     silent one was counted and served as a phone;
//   - the tab picker gets its list from a browser with hundreds of tabs;
//   - the AI page check keeps the 6 s it asks for after its first sign of life.
// Loopback only and no platform branch: macOS and Windows run the same.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module, { createRequire } from 'node:module';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
const WS = createRequire(path.join(repoRoot, 'package.json'))('ws').WebSocket;
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-extsockets-'));
const electronStub = {
  app: { isReady: () => true, getPath: () => userDataDir, whenReady: () => Promise.resolve(), on: () => {} },
  BrowserWindow: class { static getFocusedWindow() { return null; } static getAllWindows() { return []; } },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => Buffer.from(b).toString().replace(/^enc:/, '') },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electronStub : originalLoad.call(this, request, ...rest); };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let svc;
let info;
let open;
before(async () => {
  const { PhoneMirrorService } = await import(pathToFileURL(path.join(repoRoot, 'dist-electron/electron/services/PhoneMirrorService.js')).href);
  svc = PhoneMirrorService.getInstance();
});
after(() => {
  Module._load = originalLoad;
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
});
beforeEach(async () => { open = []; info = await svc.start({ exposeOnLan: false, persist: false }); });
afterEach(async () => { for (const ws of open) ws.close(); await svc.stop({ persist: false }); });

/** One socket; `hello` says it is the extension. */
function connect(token, hello) {
  return new Promise((resolve, reject) => {
    const ws = new WS(`ws://127.0.0.1:${info.port}/ws?t=${encodeURIComponent(token)}`);
    open.push(ws);
    const frames = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    ws.on('error', reject);
    ws.on('open', () => {
      if (hello) ws.send(JSON.stringify({ type: 'hello', role: 'extension', v: 1 }));
      setTimeout(() => resolve({ ws, frames, types: () => frames.map((f) => f.type) }), 60);
    });
  });
}

test('the extension\'s sockets are not phones, whether or not they said hello', async () => {
  let rendered = 0;
  svc.setAnswerRenderer((text) => { rendered += 1; return { html: `<p>${text}</p>`, gist: text }; });
  const silent = await connect(info.extToken, false);
  const speaking = await connect(info.extToken, true);
  assert.equal(svc.hasClients(), false);
  assert.equal((await svc.snapshot()).clients, 0);
  assert.equal(svc.hasExtensionClient(), true);

  svc.publishToken('s1', 'A private answer.');
  await wait(500); // past the renderer's own pause
  assert.equal(rendered, 0, 'nothing is rendered when no phone watches');
  assert.deepEqual(silent.types(), [], 'the session is not sent to a browser');
  assert.deepEqual(speaking.types(), ['desktop-features']);

  const phone = await connect(info.token, false);
  assert.equal(svc.hasClients(), true);
  assert.equal((await svc.snapshot()).clients, 1);
  assert.ok(phone.types().includes('history'), phone.types().join());
  assert.match(JSON.stringify(phone.frames), /A private answer\./);
});

test('an extension paired with the phone\'s token is one from its hello on, as before', async () => {
  const old = await connect(info.token, true);
  assert.equal(svc.hasClients(), false);
  old.frames.length = 0;
  svc.publishToken('s2', 'words');
  await wait(60);
  assert.deepEqual(old.types().filter((t) => t === 'token'), []);
});

const tab = (id, over = {}) => ({ id, title: `Tab ${id} with a title of usual length, a site name`, url: `https://www.example.com/path/${id}?q=${'x'.repeat(90)}`, ...over });
async function listed(tabs) {
  const ext = await connect(info.extToken, true);
  const reply = svc.listTabs(1500);
  await wait(40);
  const { reqId } = ext.frames.find((f) => f.type === 'list-tabs');
  ext.ws.send(JSON.stringify({ type: 'tabs', reqId, tabs }));
  return reply;
}

test('the tab picker lists a browser with 600 tabs', async () => {
  const got = await listed(Array.from({ length: 600 }, (_, i) => tab(i)));
  assert.equal(got.length, 600);
});

test('one tab with a very long address does not empty the list', async () => {
  const got = await listed([tab(1), tab(2, { url: `https://play.example.com/#code/${'A'.repeat(300_000)}` })]);
  assert.deepEqual(got.map((t) => t.id), [1, 2]);
  assert.ok(got[1].url.length <= 2048 && got[1].url.startsWith('https://play.example.com/#code/A'));
});

test('a phone may still send short commands only', async () => {
  const phone = await connect(info.token, false);
  const heard = [];
  svc.onPhoneCommand((c) => heard.push(c));
  phone.ws.send(JSON.stringify({ type: 'chat', message: 'hi', pad: 'x'.repeat(5000) }));
  phone.ws.send(JSON.stringify({ type: 'chat', message: 'hello' }));
  await wait(80);
  assert.deepEqual(heard.map((c) => c.message), ['hello']);
});

/** A page check that shows life at once and is done after `ms`. */
async function check(ms, opts) {
  const ext = await connect(info.extToken, true);
  const result = svc.requestAutoContext(opts);
  await wait(40);
  const { reqId } = ext.frames.find((f) => f.type === 'request-auto-context');
  const ack = (status) => ext.ws.send(JSON.stringify({ type: 'capture-ack', reqId, status }));
  ack('started');
  setTimeout(() => ack('done'), ms);
  return result;
}

test('the AI page check that takes 3 s reaches the answer; without AI the limit stays 2.5 s', async () => {
  const [withAi, without] = [await check(3000, { aiClassify: true }), await check(3000, {})];
  assert.equal(withAi.attached, true);
  assert.deepEqual(without, { attached: false, reason: 'timeout' });
});
