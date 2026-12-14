// Run: node tests/installed-resume.check.mjs /absolute/path/to/original/resources/app.asar
// Serves only original public dist assets from ASAR in memory. No installation
// writes, source renderer rebuild, provider requests, Electron, or real resumes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve, extname } from 'node:path';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { transform } from 'esbuild';
import {
  INSTALLED_RENDERER_PATH, INSTALLED_PRELOAD_PATH,
  transformInstalledRenderer, transformInstalledPreload, buildInstalledResumeRendererHelper,
} from '../scripts/port-installed-resume-renderer.mjs';
import { installStub } from './diagram/overlayHarness.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const archive = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Pass the original app.asar as the only argument.');
const initialStat = await stat(archive);
const readMember = (path) => asar.extractFile(archive, join(...path.split('/')));
const originalRenderer = readMember(INSTALLED_RENDERER_PATH).toString();
const originalPreload = readMember(INSTALLED_PRELOAD_PATH).toString();
const patchedRenderer = transformInstalledRenderer(originalRenderer);
const patchedPreload = transformInstalledPreload(originalPreload);
const helper = await buildInstalledResumeRendererHelper();
let checks = 0;
function check(label, value, expected = true) {
  assert.deepEqual(value, expected, label);
  console.log(`ok ${++checks} ${label}`);
}
for (const [fn, original] of [[transformInstalledRenderer, originalRenderer], [transformInstalledPreload, originalPreload]]) {
  assert.throws(() => fn(original + '\n'), /unsupported source SHA256/);
  assert.throws(() => fn(fn(original)), /unsupported source SHA256/);
}
check('both transforms reject version drift and repeated patching', true);
await transform(patchedRenderer, { loader: 'js' });
await transform(patchedPreload, { loader: 'js' });
await transform(helper.content, { loader: 'js' });
check('localized renderer, preload and additive helper parse', true);
check('helper does not bundle a React/App graph', helper.content.length < 12_000 && !/react-dom|NativelyInterface|localStorage|console\./.test(helper.content));
const restoration = 'const a=sh(t?.resumedChat);a.length>0&&(C(a),pn.current=oh(t?.resumedChat)),ft.trackConversationStarted()';
check('original resumedChat restoration is byte-preserved', patchedRenderer.includes(restoration));
check('original screenshot pending wait is byte-preserved', patchedRenderer.includes('let d=De;for(const y of await ln.current.settle())d=Wr(d,y);'));
check('resume snapshot precedes pending-image await', patchedRenderer.indexOf('const __nativelyResumeReference=') < patchedRenderer.indexOf('for(const y of await ln.current.settle())'));
check('original voice stream options are byte-preserved', patchedRenderer.includes('window.electronAPI.streamGeminiChat(a,t.length>0?t.map(y=>y.path):void 0,f?w:h,f?{liveQuestion:!0}:{skipSystemPrompt:!0,liveQuestion:!0})'));

// Execute the REAL original preload with only Electron replaced. Every existing
// bridge keeps the same implementation and four-argument stream forwarding.
for (const platform of ['win32', 'darwin']) {
  let api;
  const calls = [];
  vm.runInNewContext(patchedPreload, {
    module: { exports: {} },
    process: { platform, env: {}, versions: {} },
    console: { log() {}, warn() {}, error() {} },
    require: (name) => {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (name, value) => { assert.equal(name, 'electronAPI'); api = value; } },
        ipcRenderer: { invoke: (...args) => { calls.push(args); return Promise.resolve(false); }, on() {}, send() {}, removeListener() {} },
      };
    },
  });
  await api.chatSelectResume();
  check(`${platform}: original preload picker invokes only intended IPC`, calls.at(-1), ['chat:select-resume']);
  const options = { referenceContext: 'SYNTHETIC_PRIVATE_PRELOAD' };
  await api.streamGeminiChat('typed', ['synthetic.png'], 'existing history', options);
  check(`${platform}: original preload still forwards fourth options by identity`, calls.at(-1)[4] === options);
  check(`${platform}: other stream arguments are unchanged`, calls.at(-1).slice(0, 4), ['gemini-chat-stream', 'typed', ['synthetic.png'], 'existing history']);
}

const cache = new Map([
  [INSTALLED_RENDERER_PATH, Buffer.from(patchedRenderer)],
  [helper.path, Buffer.from(helper.content)],
]);
const requested = new Set();
const missing = [];
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  const member = pathname === '/' ? 'dist/index.html' : `dist${pathname}`;
  if (pathname.includes('..') || !/^dist\/(?:assets\/[^/]+|index\.html|[^/]+\.(?:png|svg|ico|woff2))$/.test(member)) {
    response.writeHead(404).end(); return;
  }
  try {
    if (!cache.has(member)) cache.set(member, readMember(member));
    requested.add(member);
    response.writeHead(200, { 'Content-Type': types[extname(member)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(cache.get(member));
  } catch {
    missing.push(member);
    response.writeHead(404).end();
  }
});
await new Promise((yes) => server.listen(0, '127.0.0.1', yes));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
const first = { fileName: 'Synthetic Resume.docx', content: 'SYNTHETIC_PRIVATE_RESUME_FIRST: Built sample audio systems.' };
const second = { fileName: 'Replacement Resume.pdf', content: 'SYNTHETIC_PRIVATE_RESUME_SECOND: Maintained sample renderers.' };
const success = (attachment) => ({ success: true, attachment });
const artifacts = await mkdtemp(join(tmpdir(), 'natively-installed-resume-geometry-'));

async function checkPinnedGeometry(platform) {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
  await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await context.addInitScript(installStub, { platform, diagramsEnabled: false });
  await context.addInitScript(() => {
    const state = window.__installedResumeGeometry = { dimensions: [], envelopes: [] };
    const wrap = (api) => new Proxy(api, {
      get(target, key) {
        if (key === 'getUndetectable') return async () => true;
        if (key === 'updateContentDimensionsCentered' || key === 'updateContentDimensions') {
          return async (size) => {
            state.dimensions.push({ ...size });
            // Native width clamp only. The REAL 3.3.1 renderer computes every
            // requested height; the test never injects a height, pin, or UI state.
            return { width: Math.min(size.width, Math.floor(420 * 0.9)), height: size.height };
          };
        }
        if (key === 'overlayResizeEnvelope') return async (request) => {
          state.envelopes.push(request);
          return request.phase === 'begin' ? { width: 378, height: 810 } : request.final;
        };
        if (key === 'chatSelectResume') return async () => ({
          success: false,
          error: 'Synthetic unreadable document: export a text-based PDF or choose TXT or DOCX. '.repeat(9),
        });
        return Reflect.get(target, key);
      },
    });
    let api = window.electronAPI ? wrap(window.electronAPI) : undefined;
    Object.defineProperty(window, 'electronAPI', { configurable: true, get: () => api, set: (value) => { api = wrap(value); } });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const geometry = () => page.evaluate(() => {
    const box = (node) => {
      const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    };
    const attachment = box(document.querySelector('[data-testid="chat-resume-attachment"]'));
    const input = box(document.querySelector('[data-testid="overlay-chat-input"]'));
    const footer = box(document.querySelector('[data-model-selector-toggle]').parentElement.parentElement);
    const requested = window.__installedResumeGeometry.dimensions.at(-1);
    const covered = (rect) => Boolean(requested && rect.x >= -1 && rect.y >= -1
      && rect.right <= Math.min(requested.width, innerWidth) + 1
      && rect.bottom <= Math.min(requested.height, innerHeight) + 1);
    return {
      requested, attachment, input, footer,
      inputCovered: covered(input), footerCovered: covered(footer),
      errorHeight: document.querySelector('[data-testid="chat-resume-attachment"] [role="alert"]')?.getBoundingClientRect().height ?? 0,
      requests: window.__installedResumeGeometry.dimensions.length,
    };
  });
  try {
    await page.goto(`${base}/?window=overlay`, { waitUntil: 'load' });
    const attachment = page.getByTestId('chat-resume-attachment');
    const attach = attachment.getByRole('button', { name: 'Attach resume', exact: true });
    await expect(attach).toBeVisible({ timeout: 30_000 });
    await expect(attachment.locator(':scope > div').first()).toHaveCSS('display', 'flex');
    await expect(attach).toHaveCSS('display', 'flex');
    await expect(attach).toHaveCSS('font-size', '11px');
    check(`${platform}: original installed CSS styles attachment row and button`, true);
    await expect.poll(async () => (await geometry()).attachment.width).toBeLessThan(400);
    await expect.poll(async () => (await geometry()).inputCovered && (await geometry()).footerCovered).toBe(true);
    const idle = await geometry();
    check(`${platform}: 420px original overlay fits input/footer within native height request`, idle.inputCovered && idle.footerCovered);

    const handle = page.locator('[data-resize-handle="s"]');
    await expect(handle).toBeVisible();
    const bounds = await handle.boundingBox();
    assert.ok(bounds, 'Original 3.3.1 south resize handle has a real bounding box.');
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 80, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.__installedResumeGeometry.envelopes.some((call) => call.phase === 'end' && call.final))).toBe(true);
    // With no messages/recording, the ORIGINAL overlay mounts this scroller
    // only once its real resize gesture has established a height pin.
    await expect(page.locator('[data-viewport-box] > div')).toHaveCount(1);
    const pin = await page.evaluate(() => window.__installedResumeGeometry.envelopes.findLast((call) => call.phase === 'end').final.height);
    check(`${platform}: actual original resize drag establishes modest pin`, pin > idle.footer.bottom && pin < 600);
    await expect.poll(async () => (await geometry()).inputCovered && (await geometry()).footerCovered).toBe(true);
    const pinned = await geometry();
    const beforeFailure = pinned.requests;
    await attach.click();
    await expect(attachment.getByRole('alert')).toContainText('Synthetic unreadable document');
    await expect.poll(async () => (await geometry()).errorHeight).toBeGreaterThan(100);
    await expect.poll(async () => (await geometry()).requests).toBeGreaterThan(beforeFailure);
    await expect.poll(async () => (await geometry()).requested.height).toBeGreaterThan(pin);
    await expect.poll(async () => (await geometry()).inputCovered && (await geometry()).footerCovered).toBe(true);
    await expect(page.getByTestId('overlay-chat-input')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-model-selector-toggle]')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-viewport-box] > div')).toHaveCount(1);
    const failed = await geometry();
    check(`${platform}: long error grows original height request past existing pin`, failed.requested.height > pin);
    check(`${platform}: long error keeps input/footer inside actual requested native bounds`, failed.inputCovered && failed.footerCovered);
    check(`${platform}: styled geometry run has no renderer exceptions`, errors, []);
    const screenshot = join(artifacts, `${platform}-original-420px-pinned-long-error.png`);
    // Crop to the exact height the original renderer asks the native window to
    // adopt. A large browser viewport cannot hide a clipped-footer regression.
    await page.screenshot({ path: screenshot, clip: { x: 0, y: 0, width: 420, height: Math.ceil(failed.requested.height) } });
    console.log(`Geometry ${platform}: ${JSON.stringify({ idle, pin, pinned, failed })}`);
    console.log(`Styled screenshot: ${screenshot}`);
  } catch (error) {
    console.error(`Geometry diagnostics ${platform}:`, JSON.stringify({ errors, geometry: await geometry().catch(() => null) }));
    throw error;
  } finally {
    await context.close();
  }
}

try {
  for (const launch of [{ channel: 'chromium' }, {}, { channel: 'chrome' }]) {
    try { browser = await chromium.launch({ headless: true, ...launch }); break; } catch { /* installed browser fallback */ }
  }
  assert.ok(browser, 'An installed Playwright Chromium or Chrome is required.');
  for (const platform of ['win32', 'darwin']) {
    const context = await browser.newContext({ viewport: { width: 760, height: 1000 } });
    await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await context.addInitScript(installStub, { platform, diagramsEnabled: false });
    await context.addInitScript(() => {
      const state = window.__resumeInstalled = { results: [], pickerCalls: 0, legacy: [], direct: [], resets: 0, screenshots: 0 };
      // addInitScript order is unspecified: intercept the existing harness API assignment.
      const wrap = (api) => new Proxy(api, {
        get(target, key) {
          if (key === 'getUndetectable') return async () => true;
          if (key === 'chatSelectResume') return async () => {
            state.pickerCalls++;
            const result = state.results.shift();
            if (!result) throw new Error('Missing synthetic picker result');
            if (result.pending) return new Promise((resolve) => { state.resolvePicker = resolve; });
            if (result.reject) throw new Error('SYNTHETIC_PRIVATE_PICKER_EXCEPTION');
            return result;
          };
          if (key === 'streamGeminiChat') return async (...args) => { state.legacy.push(args); };
          if (key === 'startDirectAssist') return async (request) => { state.direct.push(request); return { accepted: true, requestId: request.requestId }; };
          if (key === 'takeScreenshot') return () => {
            state.screenshots++;
            return new Promise((resolve) => { state.resolveScreenshot = resolve; });
          };
          if (key === 'resetIntelligence') return async () => { state.resets++; };
          return Reflect.get(target, key);
        },
      });
      let api = window.electronAPI ? wrap(window.electronAPI) : undefined;
      Object.defineProperty(window, 'electronAPI', { configurable: true, get: () => api, set: (value) => { api = wrap(value); } });
      localStorage.setItem('natively_resolved_theme', 'dark');
    });
    const page = await context.newPage();
    const errors = [];
    const logs = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => logs.push(message.text()));
    try {
      await page.goto(`${base}/?window=overlay`, { waitUntil: 'load' });
      const attachment = page.getByTestId('chat-resume-attachment');
      const attach = attachment.getByRole('button', { name: 'Attach resume', exact: true });
      const replace = attachment.getByRole('button', { name: 'Replace resume', exact: true });
      const remove = attachment.getByRole('button', { name: 'Remove resume from future requests', exact: true });
      await expect(attach).toBeVisible({ timeout: 30_000 });
      check(`${platform}: real original entry loads Fg controls`, await page.getByTestId('overlay-chat-input').count(), 1);
      await expect(attachment).toContainText('TXT, DOCX, or text-based PDF');
      await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'natively_lang', newValue: 'zh' })));
      await expect(attachment.getByRole('button', { name: '上传简历', exact: true })).toBeVisible();
      await expect(attachment).toContainText('本地解析，文字提问时发给当前所选模型');
      await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'natively_lang', newValue: 'en' })));
      await expect(attach).toBeVisible();
      check(`${platform}: controls follow installed language context live`, true);
      const enqueue = (value) => page.evaluate((result) => window.__resumeInstalled.results.push(result), value);
      const calls = (kind) => page.evaluate((key) => window.__resumeInstalled[key], kind);
      const submit = async (text) => { const input = page.getByTestId('overlay-chat-input'); await input.fill(text); await input.press('Enter'); };
      const settle = async (text) => { await page.evaluate((value) => window.__emit('onGeminiStreamDone', { finalText: value }), text); };
      await enqueue({ success: false, cancelled: true });
      await attach.click();
      await expect(attach).toBeEnabled();
      check(`${platform}: initial cancellation has no attachment or error`, await attachment.getByRole('alert').count(), 0);
      await enqueue({ success: false, error: 'Synthetic unreadable PDF; choose TXT or DOCX.' });
      await attach.click();
      await expect(attachment.getByRole('alert')).toContainText('Synthetic unreadable PDF');
      check(`${platform}: initial failure reports error without attachment`, await remove.count(), 0);
      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await expect(attachment).toContainText(first.fileName);
      await enqueue({ success: false, cancelled: true });
      await replace.click();
      await expect(replace).toBeEnabled();
      await expect(attachment).toContainText(first.fileName);
      check(`${platform}: cancelled replacement retains attachment`, await attachment.getByRole('alert').count(), 0);
      await enqueue({ success: false, error: 'Synthetic replacement failed.' });
      await replace.click();
      await expect(attachment.getByRole('alert')).toContainText('Your previous resume is still attached.');
      await enqueue({ reject: true });
      await replace.click();
      await expect(attachment.getByRole('alert')).toContainText('Could not read this resume.');
      await expect(attachment).toContainText(first.fileName);
      check(`${platform}: failed or rejected replacement retains prior attachment`, true);

      await submit('Synthetic original typed question');
      await expect.poll(async () => (await calls('legacy')).length).toBe(1);
      let legacy = await calls('legacy');
      check(`${platform}: normal stream fourth options carries resume`, legacy[0][3], { referenceContext: first.content });
      check(`${platform}: raw body excluded from prompt/history arguments`, JSON.stringify(legacy[0].slice(0, 3)).includes('SYNTHETIC_PRIVATE'), false);
      await settle('Synthetic original answer for follow-up.');
      await submit('Synthetic follow-up question');
      await expect.poll(async () => (await calls('legacy')).length).toBe(2);
      legacy = await calls('legacy');
      check(`${platform}: attachment retained across sends`, legacy[1][3], { referenceContext: first.content });
      check(`${platform}: normal conversation history preserved`, legacy[1][2].includes('Synthetic original typed question'));
      await settle('Synthetic second answer.');

      // Start the ORIGINAL screenshot shortcut's pending queue, then submit and
      // replace/remove while zs awaits settle(). No patched queue/test-only hook.
      await page.evaluate(() => window.__emit('onGlobalShortcut', { action: 'takeScreenshot' }));
      await expect.poll(() => calls('screenshots')).toBe(1);
      await submit('Synthetic waiting-for-image question');
      await expect(page.getByTestId('overlay-chat-input')).toHaveValue('');
      check(`${platform}: original typed submit still waits for pending image`, (await calls('legacy')).length, 2);
      await enqueue(success(second));
      await replace.click();
      await expect(attachment).toContainText(second.fileName);
      await remove.click();
      await expect(attach).toBeVisible();
      await page.evaluate(() => window.__resumeInstalled.resolveScreenshot({ path: 'synthetic-pending.png', preview: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pAAAAABJRU5ErkJggg==' }));
      await expect.poll(async () => (await calls('legacy')).length).toBe(3);
      legacy = await calls('legacy');
      check(`${platform}: snapshot frozen BEFORE pending-image await`, legacy[2][3], { referenceContext: first.content });
      check(`${platform}: pending image behavior preserved`, legacy[2][1], ['synthetic-pending.png']);
      await settle('Synthetic answer after pending image.');
      await submit('Synthetic question after removal');
      await expect.poll(async () => (await calls('legacy')).length).toBe(4);
      check(`${platform}: removal changes only future typed requests`, (await calls('legacy'))[3][3] === undefined);
      await settle('Synthetic answer after remove.');

      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await page.evaluate(() => window.__emit('onDirectAssistEnabledChanged', true));
      await submit('Synthetic DirectAssist typed question');
      await expect.poll(async () => (await calls('direct')).length).toBe(1);
      let direct = await calls('direct');
      check(`${platform}: typed oi request carries referenceContext`, direct[0].referenceContext, first.content);
      check(`${platform}: typed oi request preserves source and currentRequest`, [direct[0].source, direct[0].currentRequest], ['typed', 'Synthetic DirectAssist typed question']);
      check(`${platform}: DirectAssist history excludes body`, JSON.stringify(direct[0].history).includes('SYNTHETIC_PRIVATE'), false);
      await enqueue(success(second));
      await replace.click();
      await expect(attachment).toContainText(second.fileName);
      await submit('Synthetic DirectAssist replacement question');
      await expect.poll(async () => (await calls('direct')).length).toBe(2);
      direct = await calls('direct');
      check(`${platform}: successful replacement used on next DA request`, direct[1].referenceContext, second.content);
      check(`${platform}: previous request snapshot retained`, direct[0].referenceContext, first.content);
      await remove.click();
      await submit('Synthetic DirectAssist removed question');
      await expect.poll(async () => (await calls('direct')).length).toBe(3);
      check(`${platform}: no DA reference property after removal`, Object.hasOwn((await calls('direct'))[2], 'referenceContext'), false);

      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await page.evaluate(() => window.__emit('onGlobalShortcut', { action: 'takeScreenshot' }));
      await expect.poll(() => calls('screenshots')).toBe(2);
      await submit('Synthetic DA waiting-for-image question');
      await expect(page.getByTestId('overlay-chat-input')).toHaveValue('');
      check(`${platform}: typed DA still awaits original pending image`, (await calls('direct')).length, 3);
      await remove.click();
      await page.evaluate(() => window.__resumeInstalled.resolveScreenshot({ path: 'synthetic-da-pending.png' }));
      await expect.poll(async () => (await calls('direct')).length).toBe(4);
      direct = await calls('direct');
      check(`${platform}: DA snapshot frozen before pending-image await`, direct[3].referenceContext, first.content);
      check(`${platform}: DA pending image preserved`, direct[3].imagePaths, ['synthetic-da-pending.png']);
      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await page.evaluate(() => window.__emit('onNativeAudioTranscript', { speaker: 'interviewer', final: true, text: 'Synthetic interviewer spoken question' }));
      await expect(page.locator('body')).toContainText('Synthetic interviewer spoken question');
      await page.evaluate(() => window.__emit('onGlobalShortcut', { action: 'whatToAnswer' }));
      await expect.poll(async () => (await calls('direct')).length).toBe(5);
      direct = await calls('direct');
      check(`${platform}: unchanged voice shortcut uses stt source`, direct[4].source, 'stt');
      check(`${platform}: attached resume is excluded from voice shortcut`, Object.hasOwn(direct[4], 'referenceContext'), false);
      await enqueue({ pending: true });
      await replace.click();
      await expect(attachment.getByRole('button', { name: 'Reading resume…' })).toBeDisabled();
      await page.evaluate(() => window.__emit('onSessionReset', { resumedChat: [
        { type: 'chat', source: 'manual_chat', question: 'Synthetic restored question', answer: 'Synthetic restored answer' },
      ] }));
      await expect(attach).toBeVisible();
      await expect(page.locator('body')).toContainText('Synthetic restored question');
      await expect(page.locator('body')).toContainText('Synthetic restored answer');
      check(`${platform}: original resumedChat UI restoration survives reset`, true);
      await enqueue(success(second));
      await attach.click();
      await expect(attachment).toContainText(second.fileName);
      await page.evaluate((result) => window.__resumeInstalled.resolvePicker(result), success(first));
      await expect(attachment).toContainText(second.fileName);
      check(`${platform}: session reset invalidates late picker and permits new choice`, true);
      await submit('Synthetic question using restored history');
      await expect.poll(async () => (await calls('direct')).length).toBe(6);
      check(`${platform}: original resumedChat DA history restored`, (await calls('direct'))[5].history, [
        { role: 'user', content: 'Synthetic restored question' },
        { role: 'assistant', content: 'Synthetic restored answer' },
      ]);
      await enqueue({ pending: true });
      await replace.click();
      await remove.click();
      await page.evaluate((result) => window.__resumeInstalled.resolvePicker(result), success(first));
      await expect(attach).toBeVisible();
      check(`${platform}: remove invalidates pending picker`, true);
      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      // Existing reset shortcut, with no active stream, calls the actual Ea.
      await page.evaluate(() => { window.__emit('onDirectAssistEnabledChanged', false); window.__emit('onSessionReset'); });
      await enqueue(success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await page.getByTestId('overlay-chat-input').press(platform === 'darwin' ? 'Meta+r' : 'Control+r');
      await expect.poll(() => calls('resets')).toBeGreaterThan(0);
      await expect(attach).toBeVisible();
      check(`${platform}: original local reset Ea clears attachment`, true);
      check(`${platform}: no raw body in visible DOM`, (await page.locator('body').innerText()).includes('SYNTHETIC_PRIVATE'), false);
      check(`${platform}: no raw body in browser storage`, await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('SYNTHETIC_PRIVATE')), false);
      check(`${platform}: no raw body/exception text logged`, logs.some((text) => text.includes('SYNTHETIC_PRIVATE')), false);
      check(`${platform}: original renderer has no exceptions`, errors, []);
    } catch (error) {
      console.error('Renderer diagnostics:', JSON.stringify({ platform, errors, missing, tail: logs.slice(-8), body: await page.locator('body').innerText().catch(() => '') }));
      throw error;
    } finally {
      await context.close();
    }
    await checkPinnedGeometry(platform);
  }
  check('actual original renderer and installed imports served', requested.has(INSTALLED_RENDERER_PATH) && requested.has('dist/assets/App-CFMCQUsz.js') && requested.has('dist/assets/data-vendor-B3TydLvu.js'));
  check('ASAR timestamp and size untouched', [(await stat(archive)).mtimeMs, (await stat(archive)).size], [initialStat.mtimeMs, initialStat.size]);
  check('original ASAR renderer still unchanged', createHash('sha256').update(readMember(INSTALLED_RENDERER_PATH)).digest('hex'), createHash('sha256').update(originalRenderer).digest('hex'));
  console.log(`PASS ${checks} installed original-renderer/preload checks (simulated win32 and darwin).`);
} finally {
  await browser?.close();
  await new Promise((yes) => server.close(yes));
}
