// Regression check: the overlay's answer area must be able to appear while the
// question box has its caret, or text is selected, and the mouse moves.
//
// Background: its faded edges were scroll-driven animations. In Electron 43.7.7
// that combination crashes the renderer in under a second (EXC_BREAKPOINT in
// Document::UpdateStyleAndLayoutTreeForThisDocument under LayoutSelection::
// Commit); without any one of the three it never does. Users of 3.3.3 lost the
// overlay in the middle of a meeting that way.
//
// Runs in Electron, since the bug is Chromium's. The shipped CSS rule and
// src/lib/scrollFade.ts are driven by random changes like a streaming answer's,
// the area is taken out and put back, and the mouse moves all the time.
// A control page with the old scroll-driven CSS runs beside them: it crashes in
// 43.7.7, which shows that the page would find the bug. When an Electron update
// ends that, the control only says so.
//
// Run: npm run test:overlay:selection
import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MS = Number(process.env.CHECK_MS || 12_000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-scroll-fade-'));
app.setPath('userData', path.join(dir, 'profile'));
app.dock?.hide?.();

const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
const from = css.indexOf('@property --ov-fade-top');
const shipped = css.slice(from, css.indexOf('.overlay-chip-surface {', from));
if (from < 0 || !shipped.includes('.overlay-scroll-fade {')) throw new Error('the .overlay-scroll-fade rule was not found in src/index.css (run from the repo root)');
const old = `${shipped}
@keyframes t { to { --ov-fade-top: 24px; } } @keyframes b { from { --ov-fade-bottom: 32px; } to { --ov-fade-bottom: 0px; } }
.overlay-scroll-fade { animation: t linear both, b linear both; animation-timeline: scroll(self y), scroll(self y); animation-range: 0px 24px, calc(100% - 32px) 100%; }`;

const page = (style, script, caret) => `<!doctype html><meta charset=utf-8><style>${style}
.shell { container-type: inline-size; width: 600px } #a { height: 300px; overflow-y: auto } p { margin: 8px }</style>
<div class=shell><p id=q>an earlier question, selected to copy it</p><div id=a class=overlay-scroll-fade></div><textarea id=t>a question typed here</textarea></div>
<script>${script}</script><script>
const a = document.getElementById('a'), t = document.getElementById('t'), R = (k) => Math.floor(Math.random() * k);
const add = () => { const p = document.createElement('p'); p.textContent = 'some answer text that is long enough to wrap when the shell is narrow enough for it'; a.append(p); };
for (let i = 0; i < 4; i++) add();
const attach = () => (window.F ? F.attachScrollFade(a, { top: 24, bottom: 32, name: '--ov-fade' }) : () => {});
let detach = attach();
const reappear = () => { const p = a.parentNode, next = a.nextSibling; detach(); a.remove(); p.insertBefore(a, next); detach = attach(); };
function pick() {
  if (${caret}) { t.focus(); t.setSelectionRange(R(4), R(12) + 1); return; }
  // Half the time above the area: a selection inside it goes when the area is taken out.
  const ps = R(2) ? [document.getElementById('q')] : a.querySelectorAll('p'), x = ps[R(ps.length)].firstChild, y = ps[R(ps.length)].firstChild;
  getSelection().setBaseAndExtent(x, R(x.length), y, R(y.length));
}
let steps = 0, wrong = 0;
function step() {
  steps++;
  for (let k = 0; k <= R(3); k++) [add, () => a.lastElementChild.firstChild.appendData(' more words'.repeat(1 + R(6))),
    () => { a.scrollTop = a.scrollHeight; }, () => { a.scrollTop = R(a.scrollHeight); },
    () => { while (a.children.length > 3 + R(20)) a.firstElementChild.remove(); }, () => { a.style.height = 120 + R(400) + 'px'; },
    () => { a.parentElement.style.width = 420 + R(300) + 'px'; }, () => { a.innerHTML = ''; add(); }, reappear][R(9)]();
  if (R(2)) pick(); if (R(2)) document.elementFromPoint(R(600), R(500));
}
const timer = setInterval(step, 2); let go = true; (function f() { if (!go) return; step(); requestAnimationFrame(f); })();
// Stopped, then: do the two lengths say what the scroll position says?
window.finish = async () => {
  clearInterval(timer); go = false; const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const seen = [];
  a.innerHTML = ''; for (let i = 0; i < 20; i++) add(); a.style.height = '300px';
  for (const at of [0, 10, 200, a.scrollHeight - 300 - 10, a.scrollHeight]) { a.scrollTop = at; await frame(); const s = getComputedStyle(a); seen.push(s.getPropertyValue('--ov-fade-top') + '/' + s.getPropertyValue('--ov-fade-bottom')); }
  a.innerHTML = ''; add(); await frame(); const s = getComputedStyle(a); seen.push(s.getPropertyValue('--ov-fade-top') + '/' + s.getPropertyValue('--ov-fade-bottom'));
  return { steps, seen: seen.join(' ') };
};
</script>`;

async function run(name, html) {
  const file = path.join(dir, `${name}.html`);
  fs.writeFileSync(file, html);
  const w = new BrowserWindow({ show: false, width: 700, height: 600, webPreferences: { backgroundThrottling: false } });
  const started = Date.now();
  const crashed = new Promise((r) => w.webContents.on('render-process-gone', (_e, d) => r({ crashed: true, reason: d.reason, afterMs: Date.now() - started })));
  await w.loadFile(file);
  const mouse = setInterval(() => { if (!w.isDestroyed() && !w.webContents.isCrashed()) w.webContents.sendInputEvent({ type: 'mouseMove', x: Math.floor(Math.random() * 600), y: Math.floor(Math.random() * 500) }); }, 7);
  const lived = new Promise((r) => setTimeout(r, MS)).then(() => (w.webContents.isCrashed() ? null : w.webContents.executeJavaScript('finish()')));
  const result = await Promise.race([crashed, lived.then((v) => v ?? crashed)]);
  clearInterval(mouse);
  if (!w.isDestroyed()) w.destroy();
  return { name, ...result };
}

app.on('window-all-closed', () => { /* stays until every page is done */ });
app.whenReady().then(async () => {
  let failed = false;
  try {
    const { outputFiles } = await build({ entryPoints: [path.resolve('src/lib/scrollFade.ts')], bundle: true, write: false, format: 'iife', globalName: 'F', logLevel: 'error' });
    const script = outputFiles[0].text.replace('var F =', 'window.F =');
    const results = await Promise.all([run('selection', page(shipped, script, false)), run('caret', page(shipped, script, true)), run('control', page(old, '', true))]);
    const want = '0px/32px 10px/32px 24px/32px 24px/10px 24px/0px 0px/0px';
    for (const r of results) {
      if (r.name === 'control') { console.log(`control (old CSS): ${r.crashed ? `crashed after ${r.afterMs} ms, as expected in Electron 43.7.7` : `did not crash in Electron ${process.versions.electron}: the Chromium bug may be gone`}`); continue; }
      const ok = !r.crashed && r.steps > 500 && r.seen === want;
      failed ||= !ok;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${r.name}: ${r.crashed ? `the window crashed (${r.reason}) after ${r.afterMs} ms` : `${r.steps} random changes, fades ${r.seen}`}`);
    }
  } catch (e) { failed = true; console.error('FAIL', e); }
  // The profile is still in use on Windows until the app has ended.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the system's temp folder */ }
  app.exit(failed ? 1 : 0);
});
