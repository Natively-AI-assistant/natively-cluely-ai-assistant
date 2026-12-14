import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../installed-resume-check-bootstrap.cjs', import.meta.url), 'utf8');

test('ordinary installed launch does not load test dependencies or touch any path', () => {
  vm.runInNewContext(source, {
    process: { env: {} },
    require() { throw new Error('ordinary launch must not import anything'); },
  });
});

for (const platform of ['win32', 'darwin']) {
  test(`${platform}: isolates appData and userData before startup consumers, reports no content`, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'natively-install-bootstrap-'));
    const token = randomBytes(32).toString('hex');
    const jobs = [];
    const events = new Map();
    const handlers = new Map();
    const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
    let quitCallback;
    let captureCallback;
    let watcherRemoved = false;
    let quitCalls = 0;
    const paths = new Map();
    const env = { NATIVELY_RESUME_INSTALL_CHECK_ROOT: root, NATIVELY_RESUME_INSTALL_CHECK_TOKEN: token };
    const app = {
      isPackaged: true,
      getVersion: () => '3.3.1',
      setPath: (key, value) => paths.set(key, value),
      getPath(key) {
        assert.ok(paths.has(key), 'must not consult the original profile path');
        return paths.get(key);
      },
      whenReady: () => Promise.resolve(),
      on(name, callback) { events.set(name, callback); },
      exit() { assert.fail('isolation should not fail'); },
      quit() { quitCalls++; events.get('quit')?.(); },
    };
    writeFileSync(path.join(root, '.installation-check-token'), token);
    try {
      vm.runInNewContext(source, {
        process: { env, platform, pid: 123, execPath: '/staged/Natively.exe' }, URL,
        require(name) {
          if (name === 'node:fs') return {
            ...require(name),
            watchFile(file, options, callback) {
              assert.equal(options.persistent, false);
              if (file === path.join(root, 'quit-request')) quitCallback = callback;
              else if (file === path.join(root, 'capture-request')) captureCallback = callback;
              else assert.fail('unexpected watcher');
            },
            unwatchFile(file) {
              assert.ok(['quit-request', 'capture-request'].includes(path.basename(file)));
              watcherRemoved = true;
            },
          };
          if (name === 'electron') return {
            app, ipcMain,
            BrowserWindow: { getAllWindows: () => [{
              id: 1, isVisible: () => true,
              getBounds: () => ({ x: 0, y: 0, width: 600, height: 300 }),
              webContents: {
                getURL: () => 'file:///staged/dist/index.html?window=overlay',
                executeJavaScript: async () => ({ present: true, buttons: ['Attach resume'] }),
                capturePage: async (_rect, options) => {
                  assert.equal(options.stayHidden, true);
                  return { toPNG: () => Buffer.from('synthetic image') };
                },
              },
            }] },
          };
          return require(name);
        },
        setTimeout(callback, delay) { jobs.push({ callback, delay }); return { unref() {} }; },
      });
      await Promise.resolve();
      const attachment = { fileName: 'private-name.txt', content: 'PRIVATE_DOCUMENT_TEXT' };
      ipcMain.handle('chat:select-resume', async () => ({ success: true, attachment }));
      assert.equal((await handlers.get('chat:select-resume')()).attachment, attachment);
      const pickerReport = readFileSync(path.join(root, 'resume-picker.jsonl'), 'utf8');
      assert.equal(pickerReport.includes('PRIVATE_DOCUMENT_TEXT'), false);
      assert.equal(pickerReport.includes('private-name'), false);
      assert.equal(JSON.parse(pickerReport.trim().split('\n')[1]).characters, attachment.content.length);
      await jobs.find((job) => job.delay === 1000).callback();
      assert.ok(existsSync(path.join(root, 'resume-picker-result.png')));
      await captureCallback({ mtimeMs: 1 });
      assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'requested-overlay-state.json'), 'utf8')), { present: true, buttons: ['Attach resume'] });
      assert.equal(paths.size, 4);
      assert.equal(env.APPDATA, path.join(root, 'appData'));
      assert.equal(paths.get('userData'), path.join(root, 'appData', platform === 'win32' ? 'audiodg' : 'corespeechd'));
      for (const directory of paths.values()) assert.ok(existsSync(directory));
      await jobs.find((job) => job.delay === 3000).callback();
      const report = JSON.parse(readFileSync(path.join(root, 'ready.json'), 'utf8'));
      assert.equal(report.packaged, true);
      assert.equal(report.version, '3.3.1');
      assert.equal(report.windows[0].window, 'overlay');
      assert.equal(JSON.stringify(report).includes(token), false);
      assert.equal(report.executable, '/staged/Natively.exe');
      assert.equal(report.windows[0].screenshot, 'window-1.png');
      assert.equal(readFileSync(path.join(root, 'window-1.png'), 'utf8'), 'synthetic image');
      assert.deepEqual(Object.keys(report).sort(), ['executable', 'packaged', 'paths', 'pid', 'version', 'windows']);
      quitCallback({ mtimeMs: 0 });
      assert.equal(quitCalls, 0);
      quitCallback({ mtimeMs: 1 });
      assert.equal(quitCalls, 1);
      assert.equal(watcherRemoved, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('rejects a directory without the matching explicit test token before changing app paths', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'natively-install-bootstrap-'));
  writeFileSync(path.join(root, '.installation-check-token'), 'different');
  try {
    assert.throws(() => vm.runInNewContext(source, {
      process: { env: {
        NATIVELY_RESUME_INSTALL_CHECK_ROOT: root,
        NATIVELY_RESUME_INSTALL_CHECK_TOKEN: 'a'.repeat(64),
      } },
      require(name) {
        if (name === 'electron') return { app: { setPath() { assert.fail('must not change paths'); } } };
        return require(name);
      },
    }), /token does not match/);
    assert.equal(existsSync(path.join(root, 'appData')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
