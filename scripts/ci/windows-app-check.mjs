// Starts the packaged Windows app on a real Windows and uses it, first the last release, then this version in its
// place with the same profile, as after an update, then this version on an empty profile. What worked before has to
// work after.
//
//   node scripts/ci/windows-app-check.mjs <released Setup.exe> <release/win-unpacked> <folder for the results>
//
// The new version comes unpacked: scripts/package-app.js makes no installer without the calendar secret, which this
// machine has not. So the released installer is tested here, the new one is not.
//
// Only for a throw-away machine (.github/workflows/windows-app-check.yml): it installs and removes the app and deletes
// its profile. The app is driven through the debugging port, which Chromium opens on a command line switch; no build
// has it on. The app may not reach the internet here: a firewall rule keeps installs, statistics and update checks of
// this machine out of the real numbers. AI answers come from a small server in this file. No key, no secret.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'win32' || !process.env.CI) {
  console.error('Only for a Windows CI machine: it deletes the Natively profile of the user it runs as.');
  process.exit(2);
}

const [oldSetup, newApp, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
const APP_DIR = 'C:\\natively-app-check';
const EXE = path.join(APP_DIR, 'Natively.exe');
const LOG = path.join(os.homedir(), 'Documents', 'natively_debug.log');
const PORT = 9333;
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ps = (script) => (spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).stdout ?? '').trim();
const short = (v, n = 220) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s === undefined ? 'nothing' : s.length > n ? `${s.slice(0, n)}...` : s; };
const sizeOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .reduce((sum, e) => sum + fs.statSync(path.join(e.parentPath, e.name)).size, 0);
const processes = () => { const t = ps("@(Get-Process Natively -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64,WorkingSet64) | ConvertTo-Json -Compress"); return t ? [JSON.parse(t)].flat() : []; };
const crashes = () => Number(ps("@(Get-WinEvent -FilterHashtable @{LogName='Application';Id=1000} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'Natively' }).Count") || 0);

/** Stops the check rather than start an app that Windows does not hold back. */
function noInternet(exe) {
  const rule = `natively-check ${exe}`;
  ps(`Remove-NetFirewallRule -DisplayName '${rule}' -ErrorAction SilentlyContinue; Set-NetFirewallProfile -All -Enabled True; New-NetFirewallRule -DisplayName '${rule}' -Direction Outbound -Program '${exe}' -RemoteAddress Internet -Action Block`);
  const held = ps(`(Get-NetFirewallRule -DisplayName '${rule}' -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Block' } | Measure-Object).Count`);
  if (held !== '1') throw new Error(`no firewall rule for ${exe}, so it is not started`);
}

/** A Setup.exe is run, silently; an unpacked app takes the place of the installed one. */
function install(from) {
  const t0 = Date.now();
  const unpacked = fs.statSync(from).isDirectory();
  let exit = 0;
  if (unpacked) {
    fs.rmSync(APP_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    fs.cpSync(from, APP_DIR, { recursive: true });
  } else {
    exit = spawnSync(from, ['/S', `/D=${APP_DIR}`], { timeout: 300_000 }).status;
  }
  const mb = Math.round(sizeOf(APP_DIR) / 1e6);
  noInternet(EXE);
  return { exit, seconds: unpacked ? null : Math.round((Date.now() - t0) / 1000), installedMb: mb, setupMb: unpacked ? null : Math.round(fs.statSync(from).size / 1e6) };
}

function profileDirs() {
  return ['natively', 'Natively'].map((n) => path.join(process.env.APPDATA, n)).filter((d) => fs.existsSync(d));
}

/** An OpenAI-style server on this machine: the AI of the test. It keeps the requests, to see what the app sent. */
async function ownModel() {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      asked.push({ url: req.url, bytes: body.length, picture: /[A-Za-z0-9+/]{2000,}/.test(body) });
      if (/"stream":\s*true/.test(body)) {
        res.setHeader('content-type', 'text/event-stream');
        for (const word of ['The ', 'own ', 'server ', 'answers.']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'The own server answers.' } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => server.close() };
}

async function startApp({ exe = EXE, profile, env } = {}) {
  const t0 = Date.now();
  const app = spawn(exe, [`--remote-debugging-port=${PORT}`, ...(profile ? [`--user-data-dir=${profile}`] : [])], { stdio: 'ignore', ...(env ? { env: { ...process.env, ...env } } : {}) });
  let ended = null;
  app.on('exit', (code, signal) => { ended = { code, signal }; });
  const pages = async () => { try { return (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((t) => t.type === 'page'); } catch { return []; } };
  const nameOf = (t) => /window=([\w-]+)/.exec(t.url)?.[1] ?? t.url.slice(0, 60);
  const sockets = new Map();
  let nextId = 1;
  async function cdp(win, method, params = {}, ms = 60_000) {
    let s = sockets.get(win);
    if (!s || s.ws.readyState !== 1) {
      const page = (await pages()).find((t) => nameOf(t) === win);
      if (!page) throw new Error(`no window ${win}`);
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      s = { ws, waiting: new Map() };
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error(`window ${win} does not answer`)); });
      ws.onmessage = (m) => { const d = JSON.parse(m.data); s.waiting.get(d.id)?.(d); s.waiting.delete(d.id); };
      sockets.set(win, s);
    }
    const id = nextId++;
    const answer = new Promise((resolve) => s.waiting.set(id, resolve));
    s.ws.send(JSON.stringify({ id, method, params }));
    const d = await Promise.race([answer, sleep(ms).then(() => ({ error: { message: `${method}: no answer after ${ms} ms` } }))]);
    if (d.error) throw new Error(d.error.message);
    return d.result;
  }
  const evaluate = async (win, expression, ms) => {
    const r = await cdp(win, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, ms);
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 300));
    return r.result?.value;
  };
  const call = async (win, method, args = [], ms) => {
    const s = await evaluate(win, `Promise.resolve(window.electronAPI[${JSON.stringify(method)}](...${JSON.stringify(args)})).then((v) => JSON.stringify({ v }))`, ms);
    return JSON.parse(s ?? '{}').v;
  };
  let ready = false;
  while (!ready && !ended && Date.now() - t0 < 90_000) {
    try { ready = await evaluate('launcher', 'typeof window.electronAPI === "object" && document.body.innerText.trim().length > 5', 3000); } catch { /* not there yet */ }
    if (!ready) await sleep(100);
  }
  return {
    ready, startMs: Date.now() - t0, call, evaluate,
    windows: async () => (await pages()).map(nameOf).sort(),
    ended: () => ended,
    /** The next call opens its windows anew: a page that was ended has taken its connection with it. */
    forget() { for (const { ws } of sockets.values()) { try { ws.close(); } catch { /* gone with its page */ } } sockets.clear(); },
    picture: async (win, file) => fs.writeFileSync(path.join(outDir, file), Buffer.from((await cdp(win, 'Page.captureScreenshot', { format: 'png' })).data, 'base64')),
    async quit() {
      const q0 = Date.now();
      evaluate('launcher', 'window.electronAPI.quitApp(); 1', 1500).catch(() => {});
      while ((!ended || processes().length) && Date.now() - q0 < 40_000) await sleep(250);
      const left = processes().length;
      const result = { ...ended, ms: Date.now() - q0, processesLeft: left };
      if (left) ps('Stop-Process -Name Natively -Force');
      return result;
    },
  };
}

/** Making a mode needs Pro, which this machine has not; a shortcut of one's own is free. */
const OWN_SHORTCUT = 'CommandOrControl+Shift+F9';
const KEPT = [['own shortcut', 'getKeybinds', (v) => v.some((k) => k.id === 'general:toggle-visibility' && k.accelerator === OWN_SHORTCUT)], ['answer language', 'getAiResponseLanguage', (v) => v === 'Spanish'], ['words', 'getUserDictionary', (v) => JSON.stringify(v).includes('Zürich')],
  ['stored key', 'getStoredCredentials', (v) => v.hasGeminiKey === true], ['own AI', 'getCustomProviders', (v) => v.some((p) => p.id === 'own1')], ['theme', 'getThemeMode', (v) => JSON.stringify(v).includes('light')]];

async function use(label, { expectKept }) {
  const R = { label, steps: {} };
  const crashesBefore = crashes();
  const ai = await ownModel();
  let app = await startApp();
  R.startMs = app.startMs;
  /** One step: it is fine when `good` says so about the answer. A thrown error is not. */
  const step = async (name, act, good = (v) => v !== undefined && v?.success !== false && !v?.error) => {
    const t0 = Date.now();
    let value; let ok;
    try { value = await act(); ok = !!good(value); } catch (e) { value = `threw ${e.message}`; ok = false; }
    R.steps[name] = { ok, ms: Date.now() - t0, value: short(value) };
    console.log(`${label} | ${ok ? 'ok  ' : 'FAIL'} | ${name} | ${Date.now() - t0} ms | ${short(value, 160)}`);
    return value;
  };
  const L = (method, ...args) => app.call('launcher', method, args);

  await step('the app starts', () => app.ready, (v) => v === true);
  if (!app.ready) { R.quit = await app.quit(); ai.close(); return R; }
  if (expectKept) for (const [name, get, good] of KEPT) await step(`kept from 3.3.3: ${name}`, () => L(get), good);
  await step('system', async () => `${await L('getOsVersion')} ${await L('getArch')}`, (v) => /win/i.test(v));
  await sleep(20_000);
  const idle = processes();
  R.memory = { processes: idle.length, privateMb: Math.round(idle.reduce((s, p) => s + p.PrivateMemorySize64, 0) / 1e6) };

  // what only works when the native libraries of the package load
  await step('local models, database, pictures, sound module', () => L('runLocalFallbackPreflight'), (v) => v.ok === true);
  await step('providers ready', () => L('getProviderStatuses'), (v) => ['local-embedding', 'local-reranker', 'native-audio'].every((id) => JSON.stringify(v).includes(id)));
  await step('sound module', () => L('getNativeAudioStatus'));
  await step('microphones', () => L('getInputDevices'), Array.isArray);
  // The bundled model really runs here. testEmbeddingModel never tries it: it asks only the providers one can choose.
  await step('notes search model', () => L('testLocalEmbeddingModel', 'multilingual-e5-small'), (v) => v.success === true && v.dimensions === 384);

  // settings, a key in the Windows credential store, a mode, an own AI
  await step('statistics off', () => L('setUsageStatistics', false));
  await step('answer language', () => L('setAiResponseLanguage', 'Spanish'));
  await step('words', () => L('setUserDictionary', ['Natively', 'Zürich']));
  await step('theme', () => L('setThemeMode', 'light'), () => true);
  await step('save a key', () => L('setGeminiApiKey', 'AIzaTESTTESTTESTTESTTESTTESTTESTTEST123'));
  if (!expectKept) await step('own shortcut', () => L('setKeybind', 'general:toggle-visibility', OWN_SHORTCUT));
  await step('own AI', () => L('saveCustomProvider', { id: 'own1', name: 'Own server', responsePath: 'choices[0].message.content',
    curlCommand: `curl ${ai.url}/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"m","stream":true,"messages":[{"role":"user","content":[{"type":"text","text":"{{TEXT}}"},{"type":"image_url","image_url":{"url":"data:image/png;base64,{{IMAGE_BASE64}}"}}]}]}'` }));
  await step('use the own AI', () => L('setModel', 'own1'));

  // a meeting: windows, a question, pictures
  await step('meeting starts', () => L('startMeeting', {}));
  await sleep(4000);
  await step('meeting windows', () => app.windows(), (v) => v.includes('overlay'));
  await app.evaluate('overlay', `(() => { window.__seen = []; for (const k of Object.keys(window.electronAPI).filter((k) => /^on[A-Z]/.test(k))) { try { window.electronAPI[k]((...a) => { let s = ''; try { s = JSON.stringify(a); } catch {} window.__seen.push([k, (s ?? '').slice(0, 400)]); }); } catch {} } return 1; })()`).catch(() => {});
  const seen = async () => JSON.parse(await app.evaluate('overlay', 'JSON.stringify(window.__seen.splice(0))'));
  const ask = async (question, pictures) => {
    await seen();
    await app.call('overlay', 'streamGeminiChat', [question, pictures, null, {}]);
    for (let i = 0; i < 60; i++) { await sleep(250); const all = await app.evaluate('overlay', 'JSON.stringify(window.__seen)'); if (/StreamDone|StreamError/.test(all)) return all; }
    return 'no end';
  };
  await step('typed question', () => ask('Who answers?', null), (v) => /own/.test(v) && /StreamDone/.test(v));
  const shot = await step('screenshot', () => app.call('overlay', 'takeScreenshot'), (v) => fs.statSync(v.path).size > 1000);
  await step('question about a picture', async () => { const before = ai.asked.length; const v = await ask('What is on it?', [shot.path]); return { sentPicture: ai.asked.slice(before).some((a) => a.picture), ended: /StreamDone/.test(v) }; }, (v) => v.ended && v.sentPicture);
  await step('screenshot deleted from the disk', async () => { await app.call('overlay', 'deleteScreenshot', [shot.path]); await sleep(1500); return fs.existsSync(shot.path) ? 'still there' : 'gone'; }, (v) => v === 'gone');
  await step('shortcut Ctrl+H from outside', async () => { await seen(); ps("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^h')"); await sleep(3000); return (await seen()).map((e) => e.join(' ')); }, (v) => v.some((e) => /^onGlobalShortcut .*takeScreenshot/.test(e)));
  await step('shortcuts taken', () => L('getKeybindRegistrationFailures'), () => true);
  await app.picture('overlay', `${label}-overlay.png`).catch(() => {});
  await step('meeting ends', () => L('endMeeting'));
  await sleep(2000);

  await app.picture('launcher', `${label}-launcher.png`).catch(() => {});
  for (const tab of ['general', 'plans', 'ai-providers', 'retrieval', 'overlay', 'calendar', 'keybinds', 'phone-mirror', 'connections', 'intelligence', 'help', 'about']) {
    await step(`settings ${tab}`, async () => { await L('openSettingsTab', tab); await sleep(900); return app.evaluate('launcher', 'document.body.innerText.length'); }, (v) => v > 200);
  }
  await app.picture('launcher', `${label}-settings.png`).catch(() => {});
  R.quit = await step('quit', () => app.quit(), (v) => v.code === 0 && v.processesLeft === 0);

  app = await startApp();
  R.secondStartMs = app.startMs;
  await step('starts again', () => app.ready, (v) => v === true);
  for (const [name, get, good] of KEPT) await step(`kept after a restart: ${name}`, () => L(get), good);
  await step('quit again', () => app.quit(), (v) => v.code === 0 && v.processesLeft === 0);
  await step('no crash in the Windows event log', () => crashes() - crashesBefore, (v) => v === 0);
  ai.close();
  try { R.logErrors = fs.readFileSync(LOG, 'utf8').split('\n').filter((l) => /\[ERROR\]|Uncaught|unhandled/i.test(l)).slice(0, 40).map((l) => l.slice(0, 240)); } catch { R.logErrors = ['no log file']; }
  return R;
}

/**
 * Starts both versions in turn, each on its own profile, so that a busy moment of the machine hits both. The first
 * start of each is kept apart: there Windows reads (and Defender looks at) every file for the first time.
 */
async function compareStarts(folders, rounds = 6) {
  const runs = Object.fromEntries(Object.keys(folders).map((name) => [name, []]));
  for (let i = 0; i <= rounds; i++) {
    for (const [name, folder] of Object.entries(i % 2 ? folders : Object.fromEntries(Object.entries(folders).reverse()))) {
      const app = await startApp({ exe: path.join(folder, 'Natively.exe'), profile: `${folder}-profile` });
      await sleep(4000);
      const quit = await app.quit();
      let load = '';
      try { load = /\[Launch\] main\.js loaded in .*/.exec(fs.readFileSync(LOG, 'utf8'))?.[0] ?? ''; } catch { /* no log file */ }
      runs[name].push({ ready: app.ready, ms: app.startMs, quit: quit.code, load });
      console.log(`start ${i} | ${name} | ${app.ready ? 'ready' : 'NOT READY'} | ${app.startMs} ms | ${load}`);
    }
  }
  return Object.fromEntries(Object.entries(runs).map(([name, list]) => {
    const later = list.slice(1).map((x) => x.ms).sort((a, b) => a - b);
    return [name, { veryFirstMs: list[0].ms, medianMs: later[Math.floor((later.length - 1) / 2)], fromMs: later[0], toMs: later.at(-1), allReady: list.every((x) => x.ready), load: list.at(-1).load }];
  }));
}

const clear = () => { spawnSync('taskkill', ['/F', '/T', '/IM', 'Natively.exe']); };

/**
 * Two things that ended badly in 3.3.3 for real users (reports of 26 to 28 December 2026). Each version in its own folder.
 *
 * The install folder names one AppContainer package, as other software leaves it on %LOCALAPPDATA%: Electron ends the
 * app before its first window (electron/electron#54382). utils/installDirAccess.ts adds the permission that is missing.
 *
 * The packaged app has one profile whatever --user-data-dir says, so good starts from the same folder come before this one.
 *
 * All pages are ended from outside, as in the Task Manager (exit code 1, so not a crash): opening the app again has to
 * bring a page back (utils/rendererLiveness.ts, revivePages). In a meeting, left alone, the meeting has to end by itself;
 * with the app opened again within ten seconds it has to go on (utils/windowlessMeeting.ts, 30 s).
 */
async function badDays(folder) {
  const exe = path.join(folder, 'Natively.exe');
  const profile = `${folder}-bad-days`;
  const out = {};
  const onePackage = 'S-1-15-2-1430448594-2639229838-973813799-439329657-1197984847-4069167804-1277922394';
  const set = spawnSync('icacls', [folder, '/grant', `*${onePackage}:(OI)(CI)(RX)`, '/q'], { encoding: 'utf8' });
  if (set.status !== 0) throw new Error(`the permission was not set: ${set.stdout} ${set.stderr}`);
  const first = await startApp({ exe, profile });
  out.strangePermission = { ready: first.ready, ms: first.startMs, ended: first.ended() };
  if (first.ready) await first.quit();
  clear();
  spawnSync('icacls', [folder, '/remove', `*${onePackage}`, '/q']);
  await sleep(2000);

  const app = await startApp({ exe, profile });
  await sleep(5000);
  const endPages = async () => {
    const pids = ps("(Get-CimInstance Win32_Process -Filter \"Name='Natively.exe'\" | Where-Object { $_.CommandLine -match '--type=renderer' }).ProcessId -join ' '").split(/\s+/).filter(Boolean);
    for (const pid of pids) spawnSync('taskkill', ['/F', '/PID', pid]);
    await sleep(3000);
    app.forget();
    return pids.length;
  };
  const text = () => app.evaluate('launcher', 'document.body.innerText.trim().length', 4000).catch((e) => String(e.message).slice(0, 80));
  const openAgain = async () => {
    spawnSync(exe, [`--user-data-dir=${profile}`], { timeout: 60_000, stdio: 'ignore' }); // the running app answers this one
    let answer;
    for (let i = 0; i < 20; i++) { await sleep(1000); answer = await text(); if (answer > 5) break; app.forget(); }
    return answer;
  };
  const pagesEnded = await endPages();
  const before = await text();
  app.forget();
  const after = await openAgain();
  out.endedPages = { ready: app.ready, pagesEnded, stillRunning: !app.ended(), before, after, back: after > 5 };

  if (out.endedPages.back) { // 3.3.3 has no page left to ask
    const inMeeting = () => app.call('launcher', 'getMeetingActive', [], 10_000).catch((e) => String(e.message).slice(0, 80));
    await app.call('launcher', 'startMeeting', [{}]);
    await sleep(3000);
    const m = out.meeting = { started: await inMeeting() };
    m.pagesEnded = await endPages();
    await sleep(5000);
    await openAgain();
    await sleep(35_000);
    m.openedInTime = await inMeeting();
    await endPages();
    await sleep(40_000);
    await openAgain();
    m.leftAlone = await inMeeting();
    m.good = m.started === true && m.openedInTime === true && m.leftAlone === false;
  }
  await app.quit().catch(() => {});
  clear();
  return out;
}

/**
 * A meeting started the moment the launcher is there. The overlay's page loads only once the launcher stands
 * (electron/utils/overlayPageLoads.ts), so this start has to fetch it: the overlay must be drawn and answer.
 */
async function earlyMeeting(name, folder) {
  const app = await startApp({ exe: path.join(folder, 'Natively.exe'), profile: `${folder}-profile` });
  const out = { ready: app.ready };
  if (app.ready) {
    out.before = await app.windows();
    const t0 = Date.now();
    try { await app.call('launcher', 'startMeeting', [{}]); } catch (e) { out.error = String(e.message).slice(0, 160); }
    out.startMs = Date.now() - t0;
    while (!out.overlayMs && Date.now() - t0 < 20_000) {
      const drawn = await app.evaluate('overlay', 'typeof window.electronAPI === "object" && document.body.innerText.trim().length > 5', 3000).catch(() => false);
      if (drawn) out.overlayMs = Date.now() - t0; else await sleep(50);
    }
    await sleep(2000);
    out.active = await app.call('overlay', 'getMeetingActive', [], 10_000).catch((e) => String(e.message).slice(0, 80));
    await app.picture('overlay', `early-meeting-${name}.png`).catch(() => {});
    await app.call('launcher', 'endMeeting').catch(() => {});
  }
  out.quit = (await app.quit().catch(() => null))?.code;
  clear();
  out.good = out.ready && !out.error && out.overlayMs > 0 && out.active === true && out.quit === 0;
  return out;
}

/**
 * PDFs added to a mode one after the other. Each is read in a thread of its own (electron/services/documentTextReader.ts):
 * on 28 December 2026 the end of that thread ended the whole app on Windows after about one PDF in five. The test entrance
 * (NATIVELY_E2E) takes the place of the file dialog and of Pro, which a mode needs; the reading is the app's own.
 */
async function documents(folder) {
  const files = path.join(os.tmpdir(), 'natively check files');
  fs.mkdirSync(files, { recursive: true });
  const app = await startApp({ exe: path.join(folder, 'Natively.exe'), profile: `${folder}-documents`, env: { NATIVELY_E2E: '1', NATIVELY_E2E_REFERENCE_ROOT: files } });
  const out = { ready: app.ready, read: 0 };
  try {
    await app.call('launcher', 'e2eInvoke', ['__e2e__:enable-pro', {}]);
    const mode = await app.call('launcher', 'modesCreate', [{ name: 'Documents', templateType: 'sales' }]);
    const modeId = mode?.mode?.id ?? mode?.id;
    if (!modeId) throw new Error(`no mode: ${short(mode)}`);
    for (let i = 1; i <= 20; i++) {
      const filePath = path.join(files, `file ${i}.pdf`);
      fs.copyFileSync(i === 1 ? 'tests/fixtures/modes/custom/seminar-presentation/seminar_real_thesis.pdf' : 'test-fixtures/profiles/p01/resume.pdf', filePath);
      const r = await app.call('launcher', 'e2eInvoke', ['__e2e__:upload-reference-file-from-path', { modeId, filePath }], 90_000);
      if (!r?.success || !r.file?.content?.trim()) throw new Error(`file ${i}: ${short(r)}`);
      out.read = i;
    }
    await sleep(3000);
    out.answers = await app.evaluate('launcher', 'document.body.innerText.trim().length > 5', 5000);
  } catch (e) { out.error = String(e.message).slice(0, 200); }
  out.ended = app.ended();
  out.quit = out.ended ? null : (await app.quit().catch(() => null))?.code;
  clear();
  out.good = out.ready && out.read === 20 && out.answers === true && !out.ended && out.quit === 0;
  return out;
}

const results = {};
results.defender = ps('$d = Get-MpComputerStatus; "real-time protection: $($d.RealTimeProtectionEnabled), on access: $($d.OnAccessProtectionEnabled)"') || 'no answer';
console.log(`Defender, ${results.defender}`);
results.oldInstall = install(oldSetup);
results.old = await use('3.3.3', { expectKept: false });
const TIMED = { old: 'C:\\natively-timed-old', new: 'C:\\natively-timed-new' };
fs.cpSync(APP_DIR, TIMED.old, { recursive: true });
fs.cpSync(newApp, TIMED.new, { recursive: true });
for (const dir of Object.values(TIMED)) noInternet(path.join(dir, 'Natively.exe'));
results.newInstall = install(newApp);
results.updated = await use('new, as an update', { expectKept: true });
for (const dir of profileDirs()) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
results.fresh = await use('new, fresh', { expectKept: false });
results.starts = await compareStarts(TIMED);
results.early = { old: await earlyMeeting('old', TIMED.old), new: await earlyMeeting('new', TIMED.new) };
console.log(`early meeting | ${JSON.stringify(results.early)}`);
results.documents = { old: await documents(TIMED.old), new: await documents(TIMED.new) };
console.log(`documents | ${JSON.stringify(results.documents)}`);
results.badDays = { old: await badDays(TIMED.old), new: await badDays(TIMED.new) };
console.log(`bad days | ${JSON.stringify(results.badDays, null, 1)}`);
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));

const { old, updated, fresh } = results;
const mark = (r, name) => (r.steps[name] ? `${r.steps[name].ok ? 'ok' : 'FAIL'} ${r.steps[name].ms} ms` : '-');
const names = [...new Set([old, updated, fresh].flatMap((r) => Object.keys(r.steps)))];
const table = [
  '| | 3.3.3 | new, as an update | new, fresh |', '|---|---|---|---|',
  `| Installed | ${results.oldInstall.installedMb} MB | ${results.newInstall.installedMb} MB | |`,
  `| First start | ${old.startMs} ms | ${updated.startMs} ms | ${fresh.startMs} ms |`,
  `| Second start | ${old.secondStartMs} ms | ${updated.secondStartMs} ms | ${fresh.secondStartMs} ms |`,
  `| Memory, idle | ${old.memory?.privateMb} MB in ${old.memory?.processes} | ${updated.memory?.privateMb} MB in ${updated.memory?.processes} | ${fresh.memory?.privateMb} MB in ${fresh.memory?.processes} |`,
  ...names.map((n) => `| ${n} | ${mark(old, n)} | ${mark(updated, n)} | ${mark(fresh, n)} |`),
  '', `Starts in turn, own profile each (Defender: ${results.defender})`, '', '| | 3.3.3 | new |', '|---|---|---|',
  ...[['Very first start', (x) => `${x.veryFirstMs} ms`], ['Later starts, median of 6', (x) => `${x.medianMs} ms (${x.fromMs} to ${x.toMs})`], ['Every start ready', (x) => x.allReady], ['Loading main.js', (x) => x.load || '-']]
    .map(([name, of]) => `| ${name} | ${of(results.starts.old)} | ${of(results.starts.new)} |`),
  ...[['A meeting started the moment the launcher is there', (x) => `${x.good ? 'ok' : 'FAIL'}, overlay after ${x.overlayMs} ms`]]
    .map(([name, of]) => `| ${name} | ${of(results.early.old)} | ${of(results.early.new)} |`),
  `| 20 PDFs added one after the other | ${[results.documents.old, results.documents.new].map((x) => `${x.good ? 'ok' : 'FAIL'}, ${x.read} read`).join(' | ')} |`,
  ...[['Starts from a folder with a strange permission', (x) => x.strangePermission.ready], ['Pages ended in the Task Manager are back when the app is opened again', (x) => x.endedPages.back], ['A meeting without any window ends by itself, and goes on when the app is opened in time', (x) => x.meeting?.good ?? 'no page to ask']]
    .map(([name, of]) => `| ${name} | ${of(results.badDays.old)} | ${of(results.badDays.new)} |`),
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);

// Worse than the release: a step that worked there and does not here, or one that only this version has and fails.
const worse = names.flatMap((n) => [updated, fresh].filter((r) => r.steps[n] && !r.steps[n].ok && old.steps[n]?.ok !== false).map((r) => `${r.label}: ${n}: ${r.steps[n].value}`));
if (!results.starts.new.allReady) worse.push('new: a start in turn did not get ready');
if (!results.early.new.good) worse.push(`new: a meeting started the moment the launcher is there: ${JSON.stringify(results.early.new)}`);
if (!results.documents.new.good) worse.push(`new: 20 PDFs added one after the other: ${JSON.stringify(results.documents.new)}`);
if (!results.badDays.new.strangePermission.ready) worse.push('new: does not start from a folder with a strange permission');
if (!results.badDays.new.meeting?.good) worse.push(`new: a meeting whose pages were ended: ${JSON.stringify(results.badDays.new.meeting)}`);
if (!results.badDays.new.endedPages.back) worse.push('new: pages that were ended are not back when the app is opened again');
if (worse.length) { console.error(`\nWorse than the released version:\n${worse.join('\n')}`); process.exit(1); }
console.log('\nNothing that worked in the released version fails in this one.');
