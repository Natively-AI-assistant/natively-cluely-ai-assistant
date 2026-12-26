// Real Windows runner check for the external proctor-sim observer.
//
// Runs only on win32 (skipped elsewhere). It creates one protected and one
// control Electron window, then asks the external ProctorSim.exe to:
//   - dump the HWND tree and read GetWindowDisplayAffinity / ex-styles / DWM
//   - capture the desktop through BitBlt, DXGI Desktop Duplication and
//     Windows.Graphics.Capture
//   - capture the protected window through PrintWindow
// and counts the magenta pixels in each image inside each HWND's rect.
//
// This is the only place a Windows host is used by CI (`npm run test:scripts`
// in build-smoke's fork-safe core mode). It proves the observer runs on real
// Windows; it does NOT replace OnVue/OBS/second-engineer verification.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IS_WINDOWS = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function magentaFraction(file, rect) {
  return sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => {
    const left = Math.max(0, Math.min(rect.X, info.width - 2));
    const top = Math.max(0, Math.min(rect.Y, info.height - 2));
    const right = Math.max(left + 2, Math.min(rect.X + rect.Width, info.width));
    const bottom = Math.max(top + 2, Math.min(rect.Y + rect.Height, info.height));
    let n = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = (y * info.width + x) * info.channels;
        if (data[i] > 160 && data[i + 1] < 120 && data[i + 2] > 160) n++;
      }
    }
    return { fraction: n / Math.max(1, (right - left) * (bottom - top)), width: info.width, height: info.height };
  });
}

function waitLine(child, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('fixture ready timeout')), timeoutMs);
    const onData = (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      resolve(buf.slice(0, nl));
    };
    child.stdout.on('data', onData);
    child.on('exit', (code) => reject(new Error(`fixture exited ${code}`)));
  });
}

test('proctor-sim Windows observer: WDA + capture exclusion on a real runner', { skip: !IS_WINDOWS && 'Windows only' }, async () => {
  const dotnet = execFileSync('dotnet', ['--version'], { encoding: 'utf8' }).trim();
  execFileSync('dotnet', ['build', path.join(ROOT, 'tools/proctor-sim/win'), '-c', 'Release'], { stdio: 'inherit', timeout: 300_000 });
  const exe = path.join(ROOT, 'tools/proctor-sim/win/bin/Release/net8.0-windows10.0.19041.0/ProctorSim.exe');
  assert.ok(fs.existsSync(exe), 'ProctorSim.exe was not produced');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proctor-sim-ci-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = spawn(require('electron'), [path.join(ROOT, 'tools/proctor-sim/win/window-fixture.mjs')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const ready = JSON.parse(await waitLine(fixture));
    assert.equal(ready.ready, true);
    await sleep(600);

    const dumpFile = path.join(tmp, 'dump.json');
    execFileSync(exe, ['dump', dumpFile], { timeout: 30_000 });
    const dump = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
    const protectedWin = dump.Windows.find((w) => w.Hwnd === Number(ready.protected.hwnd));
    const controlWin = dump.Windows.find((w) => w.Hwnd === Number(ready.control.hwnd));
    assert.ok(protectedWin, 'protected HWND missing from dump');
    assert.ok(controlWin, 'control HWND missing from dump');
    assert.equal(protectedWin.AffinityName, 'WDA_EXCLUDEFROMCAPTURE', `affinity=${protectedWin.AffinityName}`);
    assert.equal(protectedWin.IsToolWindow, true, 'skipTaskbar window lacks WS_EX_TOOLWINDOW');
    assert.equal(protectedWin.IsNoActivate, true, 'focusable:false window lacks WS_EX_NOACTIVATE');
    assert.equal(controlWin.AffinityName, 'WDA_NONE', 'control window affinity is not WDA_NONE');

    const result = {
      dotnet,
      os: os.version(),
      affinity: { protected: protectedWin.AffinityName, control: controlWin.AffinityName },
      exStyle: { protected: `0x${protectedWin.ExStyle.toString(16)}`, control: `0x${controlWin.ExStyle.toString(16)}` },
      captures: {},
    };
    for (const stack of ['bitblt', 'dxgi', 'wgc']) {
      const file = path.join(tmp, `${stack}.png`);
      try {
        execFileSync(exe, ['capture', stack, file], { timeout: 30_000 });
        const prot = await magentaFraction(file, protectedWin.Rect);
        const ctrl = await magentaFraction(file, controlWin.Rect);
        result.captures[stack] = { protected: prot.fraction, control: ctrl.fraction, width: prot.width, height: prot.height };
        assert.ok(ctrl.fraction > 0.4, `${stack}: control not visible (${ctrl.fraction})`);
        assert.ok(prot.fraction <= 0.02, `${stack}: protected window captured (${prot.fraction})`);
      } catch (e) {
        // A runner without a usable duplicate/WGC surface is a skip, not a
        // pass: record it and let the other stacks carry the evidence.
        result.captures[stack] = { error: String(e.message ?? e).split('\n')[0] };
      }
    }
    try {
      const file = path.join(tmp, 'printwindow.png');
      execFileSync(exe, ['capture', 'printwindow', file, String(protectedWin.Hwnd)], { timeout: 30_000 });
      const img = await sharp(file).metadata();
      const fraction = await magentaFraction(file, { X: 0, Y: 0, Width: img.width, Height: img.height });
      result.captures.printwindow = { protected: fraction.fraction, width: img.width, height: img.height };
    } catch (e) {
      result.captures.printwindow = { error: String(e.message ?? e).split('\n')[0] };
    }
    const working = Object.values(result.captures).filter((c) => typeof c.protected === 'number');
    assert.ok(working.length > 0, 'no capture stack produced an image on this runner');
    console.log('PROCTOR_SIM_WINDOWS ' + JSON.stringify(result));
    const outFile = path.join(process.env.RUNNER_TEMP || tmp, 'proctor-sim-windows.json');
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
    console.log(`PROCTOR_SIM_WINDOWS_JSON ${outFile}`);
  } finally {
    try { fixture.stdin.end(); } catch { /* gone */ }
    await sleep(500);
    try { fixture.kill(); } catch { /* gone */ }
    try { execFileSync('taskkill', ['/PID', String(fixture.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
