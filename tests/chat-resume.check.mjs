// Real NativelyInterface renderer + mocked preload, no native app or model calls.
// Run: node tests/chat-resume.check.mjs
// Screenshots and CDP snapshots contain synthetic data and are saved under os.tmpdir().
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { startOverlayHarness } from './diagram/overlayHarness.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Tailwind content paths resolve against cwd, including absolute script invocation.
process.chdir(root);
const artifacts = await mkdtemp(join(tmpdir(), 'natively-chat-resume-ui-'));
const runFile = promisify(execFile);
const first = { fileName: 'Synthetic Resume.docx', content: 'SYNTHETIC_PRIVATE_RESUME_123: Built a sample audio app.' };
const second = { fileName: 'Updated Synthetic Resume.pdf', content: 'SYNTHETIC_PRIVATE_RESUME_456: Maintained a sample renderer.' };
const success = (attachment) => ({ success: true, attachment });
let checks = 0;

function checked(label, actual, expected = true) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
  console.log(`ok ${checks} ${label}`);
}

async function unusedPort() {
  const probe = createServer();
  await new Promise((yes, no) => { probe.once('error', no); probe.listen(0, '127.0.0.1', yes); });
  const port = probe.address().port;
  await new Promise((yes, no) => probe.close((error) => error ? no(error) : yes()));
  assert.notEqual(port, 9222);
  assert.notEqual(port, 9229);
  return port;
}

async function agentBrowser(args) {
  const cli = ['exec', '--offline', '--package=agent-browser', '--', 'agent-browser', ...args];
  // Arguments are controlled identifiers, numeric ports, and flags, never document text.
  const result = process.platform === 'win32'
    ? await runFile(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${cli.join(' ')}`], { cwd: root, timeout: 30_000 })
    : await runFile('npm', cli, { cwd: root, timeout: 30_000 });
  return result.stdout.trim();
}

async function installResumeApi(page) {
  await page.evaluate(() => {
    const original = window.electronAPI;
    window.__resumeTest = { pickerResults: [], pickerCalls: 0, legacy: [], direct: [] };
    const overrides = {
      chatSelectResume: async () => {
        const state = window.__resumeTest;
        state.pickerCalls += 1;
        const next = state.pickerResults.shift();
        if (!next) throw new Error('Test must enqueue a picker result.');
        if (next.pending) return new Promise((resolve) => { state.resolvePicker = resolve; });
        return next;
      },
      streamGeminiChat: async (...args) => { window.__resumeTest.legacy.push(args); },
      startDirectAssist: async (request) => {
        window.__resumeTest.direct.push(request);
        return { accepted: true, requestId: request.requestId };
      },
    };
    // The existing harness stub's get trap ignores writes to its target.
    // An outer Proxy actually overrides the methods seen by the real renderer.
    window.electronAPI = new Proxy(original, {
      get(target, key) { return key in overrides ? overrides[key] : Reflect.get(target, key); },
    });
  });
}

async function enqueue(page, result) {
  await page.evaluate((value) => window.__resumeTest.pickerResults.push(value), result);
}

async function submit(page, text) {
  const input = page.getByTestId('overlay-chat-input');
  await input.fill(text);
  await input.press('Enter');
}

async function settleLegacy(page, answer) {
  await page.evaluate((text) => window.__emit('onGeminiStreamDone', { finalText: text }), answer);
  await expect(page.locator('.ai-response-card').last()).toContainText(answer);
}

async function readCalls(page, kind) {
  return page.evaluate((key) => window.__resumeTest[key], kind);
}

async function checkPinnedGeometry(harness, platform) {
  const overlay = await harness.openOverlay({
    platform,
    diagramsEnabled: false,
    width: 420,
    height: 900,
    setupContext: async (context) => {
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' || url.hostname === 'localhost'
          ? route.continue()
          : route.abort();
      });
      await context.addInitScript(() => {
        window.__geometryTest = { dimensions: [], envelopes: [] };
        const wrap = (original) => new Proxy(original, {
          get(target, key) {
            if (key === 'updateContentDimensionsCentered' || key === 'updateContentDimensions') {
              return async (size) => {
                window.__geometryTest.dimensions.push({ ...size });
                // Simulate only the IPC width echo on a narrow work area. The
                // renderer still computes and requests every height itself.
                return { width: Math.min(size.width, Math.floor(420 * 0.9)), height: size.height };
              };
            }
            if (key === 'overlayResizeEnvelope') {
              return async (request) => {
                window.__geometryTest.envelopes.push(request);
                return request.phase === 'begin' ? { width: 378, height: 810 } : request.final;
              };
            }
            return Reflect.get(target, key);
          },
        });
        // Context/page init script ordering is unspecified. Intercept the stub
        // assignment if it has not run yet, otherwise wrap the existing stub.
        let api = window.electronAPI ? wrap(window.electronAPI) : undefined;
        Object.defineProperty(window, 'electronAPI', {
          configurable: true,
          get: () => api,
          set: (value) => { api = wrap(value); },
        });
      });
    },
  });
  const { page } = overlay;
  const geometry = () => page.evaluate(() => {
    const footer = document.querySelector('[data-model-selector-toggle]').parentElement.parentElement.getBoundingClientRect();
    const input = document.querySelector('[data-testid="overlay-chat-input"]').getBoundingClientRect();
    const attachment = document.querySelector('[data-testid="chat-resume-attachment"]').getBoundingClientRect();
    const requested = window.__geometryTest.dimensions.at(-1);
    return {
      requested,
      footerBottom: footer.bottom,
      inputBottom: input.bottom,
      attachmentWidth: attachment.width,
      covered: Boolean(requested && footer.bottom <= requested.height + 1 && input.bottom <= requested.height + 1),
    };
  });
  try {
    await installResumeApi(page);
    const attach = page.getByRole('button', { name: 'Attach resume', exact: true });
    await expect(attach).toBeVisible();
    await expect.poll(async () => (await geometry()).attachmentWidth).toBeLessThan(400);
    await expect.poll(async () => (await geometry()).covered).toBe(true);
    checked(`${platform}: narrow layout fits within 400px`, (await geometry()).attachmentWidth < 400);

    // Use the actual south resize handle to establish a modest height pin;
    // no React state/ref is injected. Growing beyond auto's tolerance ensures
    // the existing release gesture keeps the pin instead of snapping to auto.
    const handle = page.locator('[data-resize-handle="s"]');
    const box = await handle.boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 80, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => window.__geometryTest.envelopes.some((call) => call.phase === 'end' && call.final))).toBeTruthy();
    // With no chat messages, this scroller is mounted only while heightPinned.
    await expect(page.locator('[data-viewport-box] > div')).toHaveCount(1);
    await expect.poll(async () => (await geometry()).covered).toBe(true);
    const idle = await geometry();
    const pin = await page.evaluate(() => window.__geometryTest.envelopes.findLast((call) => call.phase === 'end').final.height);
    checked(`${platform}: real resize gesture establishes a small height pin`, pin > 0 && pin < 500);
    checked(`${platform}: pinned idle footer is inside requested height`, idle.covered);
    await page.screenshot({ path: join(artifacts, `${platform}-narrow-pinned-idle.png`) });

    // A long, synthetic parser error grows the chrome beyond that old pin.
    // The request must follow the measured rows, even though no chat is sent.
    const error = 'Synthetic unreadable document: export a text-based PDF or choose TXT or DOCX. '.repeat(9);
    const beforeFailure = await page.evaluate(() => window.__geometryTest.dimensions.length);
    await enqueue(page, { success: false, error });
    await attach.click();
    await expect(page.getByRole('alert')).toContainText('Synthetic unreadable document');
    await expect.poll(() => page.evaluate(() => window.__geometryTest.dimensions.length)).toBeGreaterThan(beforeFailure);
    await expect.poll(async () => (await geometry()).requested.height).toBeGreaterThan(pin);
    await expect.poll(async () => (await geometry()).covered).toBe(true);
    await expect(page.locator('[data-viewport-box] > div')).toHaveCount(1);
    const failed = await geometry();
    checked(`${platform}: failed upload grows requested height beyond existing pin`, failed.requested.height > pin);
    checked(`${platform}: failed-upload footer is inside requested height`, failed.covered);
    checked(`${platform}: geometry check has no renderer exceptions`, overlay.errors, []);
    await page.screenshot({ path: join(artifacts, `${platform}-narrow-pinned-failed.png`) });
    await writeFile(join(artifacts, `${platform}-narrow-geometry.json`), JSON.stringify({
      pin,
      idle,
      failed,
      ...await page.evaluate(() => window.__geometryTest),
    }, null, 2));
  } finally {
    await overlay.context.close();
  }
}

const cdpPort = await unusedPort();
const harness = await startOverlayHarness({ root, cdpPort });
let session = '';
let cdpFailure = '';
try {
  try {
    session = await agentBrowser(['session', 'id', '--scope', 'worktree', '--prefix', 'resume-check']);
  } catch (error) {
    cdpFailure = String(error.message).split('\n')[0];
  }
  for (const platform of ['win32', 'darwin']) {
    const remoteRequests = [];
    const overlay = await harness.openOverlay({
      platform,
      diagramsEnabled: false,
      setupContext: async (context) => {
        await context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
          remoteRequests.push(url.origin);
          return route.abort();
        });
      },
    });
    const { page } = overlay;
    const consoleMessages = [];
    page.on('console', (message) => consoleMessages.push(message.text()));
    try {
      await installResumeApi(page);
      checked(`${platform}: platform provided before renderer imports`, await page.evaluate(() => window.electronAPI.platform), platform);
      const attachment = page.getByTestId('chat-resume-attachment');
      const attach = attachment.getByRole('button', { name: 'Attach resume', exact: true });
      const replace = attachment.getByRole('button', { name: 'Replace resume', exact: true });
      const remove = attachment.getByRole('button', { name: 'Remove resume from future requests', exact: true });
      await expect(attach).toBeVisible();
      await expect(attach).toHaveCSS('display', 'flex');
      checked(`${platform}: actual Tailwind layout is loaded`, true);
      await expect(attachment).toContainText('TXT, DOCX, or text-based PDF');

      await enqueue(page, { success: false, cancelled: true });
      await attach.click();
      await expect(attach).toBeEnabled();
      await expect(remove).toHaveCount(0);
      checked(`${platform}: cancelled first upload leaves no resume`, await attachment.getByRole('alert').count(), 0);

      await enqueue(page, success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await expect(attachment).toContainText(first.fileName);
      checked(`${platform}: uploaded filename shown, source document hidden`, (await page.locator('body').innerText()).includes(first.content), false);

      await enqueue(page, { success: false, cancelled: true });
      await replace.click();
      await expect(replace).toBeEnabled();
      await expect(attachment).toContainText(first.fileName);
      checked(`${platform}: cancelled replacement retains filename without error`, await attachment.getByRole('alert').count(), 0);

      await enqueue(page, { success: false, error: 'Synthetic PDF has no extractable text.' });
      await replace.click();
      await expect(attachment.getByRole('alert')).toContainText('Your previous resume is still attached.');
      await expect(attachment).toContainText(first.fileName);
      await page.screenshot({ path: join(artifacts, `${platform}-failed-replacement.png`) });
      checked(`${platform}: failure explains previous attachment retained`, true);

      if (session && !cdpFailure) {
        try {
          const snapshot = await agentBrowser(['--cdp', String(cdpPort), '--session', session, 'snapshot']);
          await writeFile(join(artifacts, `${platform}-cdp-snapshot.txt`), snapshot);
          checked(`${platform}: agent-browser CDP snapshot sees resume controls`, snapshot.includes('Replace resume'));
        } catch (error) {
          cdpFailure = String(error.message).split('\n')[0];
          console.log(`CDP tooling unavailable: ${cdpFailure}`);
        }
      }

      await submit(page, 'Synthetic first question about my experience');
      await expect.poll(async () => (await readCalls(page, 'legacy')).length).toBe(1);
      let legacy = await readCalls(page, 'legacy');
      checked(`${platform}: legacy fourth options carries exact resume text`, legacy[0][3], { referenceContext: first.content });
      checked(`${platform}: legacy third argument excludes resume text`, (legacy[0][2] || '').includes(first.content), false);
      await expect(attachment).toContainText(first.fileName);
      await settleLegacy(page, 'Synthetic prior answer for follow-up context.');

      await submit(page, 'Synthetic follow-up question');
      await expect.poll(async () => (await readCalls(page, 'legacy')).length).toBe(2);
      legacy = await readCalls(page, 'legacy');
      checked(`${platform}: resume retained across sends`, legacy[1][3], { referenceContext: first.content });
      checked(`${platform}: conversation history still contains previous question`, legacy[1][2].includes('Synthetic first question about my experience'));
      checked(`${platform}: conversation history still contains previous answer`, legacy[1][2].includes('Synthetic prior answer for follow-up context.'));
      checked(`${platform}: follow-up history still excludes raw resume`, legacy[1][2].includes(first.content), false);
      await settleLegacy(page, 'Synthetic second answer.');

      await remove.click();
      await expect(attach).toBeVisible();
      await submit(page, 'Synthetic question after removing resume');
      await expect.poll(async () => (await readCalls(page, 'legacy')).length).toBe(3);
      legacy = await readCalls(page, 'legacy');
      checked(`${platform}: removing resume excludes it from future legacy requests`, legacy[2][3] === undefined);
      checked(`${platform}: removal does not mutate already submitted request`, legacy[0][3], { referenceContext: first.content });
      await settleLegacy(page, 'Synthetic answer after removal.');

      await enqueue(page, success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await page.evaluate(() => window.__emit('onDirectAssistEnabledChanged', true));
      await submit(page, 'Synthetic DirectAssist typed question');
      await expect.poll(async () => (await readCalls(page, 'direct')).length).toBe(1);
      let direct = await readCalls(page, 'direct');
      checked(`${platform}: typed DirectAssist explicitly forwards reference context`, direct[0].referenceContext, first.content);
      checked(`${platform}: DirectAssist source remains typed`, direct[0].source, 'typed');
      checked(`${platform}: DirectAssist request text stays unchanged`, direct[0].currentRequest, 'Synthetic DirectAssist typed question');
      checked(`${platform}: DirectAssist history excludes raw resume`, JSON.stringify(direct[0].history).includes(first.content), false);

      await enqueue(page, success(second));
      await replace.click();
      await expect(attachment).toContainText(second.fileName);
      await page.screenshot({ path: join(artifacts, `${platform}-attached.png`) });
      await submit(page, 'Synthetic replacement question');
      await expect.poll(async () => (await readCalls(page, 'direct')).length).toBe(2);
      direct = await readCalls(page, 'direct');
      checked(`${platform}: successful replacement applies to next request`, direct[1].referenceContext, second.content);
      checked(`${platform}: replacement preserves in-flight request snapshot`, direct[0].referenceContext, first.content);
      await remove.click();
      await submit(page, 'Synthetic DirectAssist question after removal');
      await expect.poll(async () => (await readCalls(page, 'direct')).length).toBe(3);
      direct = await readCalls(page, 'direct');
      checked(`${platform}: no referenceContext property after removal`, Object.hasOwn(direct[2], 'referenceContext'), false);

      await enqueue(page, success(first));
      await attach.click();
      await expect(replace).toBeVisible();
      await enqueue(page, { pending: true });
      await replace.click();
      await expect(attachment.getByRole('button', { name: 'Reading resume…' })).toBeDisabled();
      await expect(attachment).toContainText(first.fileName);
      checked(`${platform}: loading keeps existing filename while replacement pending`, true);
      await page.evaluate(() => window.__emit('onSessionReset'));
      await expect(attach).toBeVisible();
      await enqueue(page, success(second));
      await attach.click();
      await expect(attachment).toContainText(second.fileName);
      await page.evaluate((result) => window.__resumeTest.resolvePicker(result), success(first));
      await expect(attachment).toContainText(second.fileName);
      checked(`${platform}: picker completion after session reset cannot restore old resume`, (await attachment.innerText()).includes(first.fileName), false);

      await enqueue(page, { pending: true });
      await replace.click();
      await expect(attachment.getByRole('button', { name: 'Reading resume…' })).toBeDisabled();
      await remove.click();
      await page.evaluate((result) => window.__resumeTest.resolvePicker(result), success(first));
      await expect(attach).toBeVisible();
      checked(`${platform}: picker completion after remove cannot restore old resume`, await remove.count(), 0);

      const storage = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
      checked(`${platform}: no raw resume text in browser storage`, /SYNTHETIC_PRIVATE_RESUME/.test(JSON.stringify(storage)), false);
      checked(`${platform}: no raw resume text logged by renderer`, consoleMessages.some((text) => text.includes('SYNTHETIC_PRIVATE_RESUME')), false);
      checked(`${platform}: no renderer exceptions`, overlay.errors, []);
      checked(`${platform}: remote requests are limited to blocked static font/analytics URLs`, remoteRequests.every((origin) => /fonts\.googleapis\.com|fonts\.gstatic\.com|googletagmanager\.com/.test(origin)));
    } finally {
      await overlay.context.close();
    }
    await checkPinnedGeometry(harness, platform);
  }
  console.log(`PASS ${checks} real-renderer checks across simulated win32 and darwin.`);
  console.log(`Synthetic screenshots and snapshots: ${artifacts}`);
  if (cdpFailure) console.log(`CDP limitation: ${cdpFailure}`);
} finally {
  await harness.close();
}
