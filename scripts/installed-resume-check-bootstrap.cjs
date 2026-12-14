'use strict';

// Loaded before the installed main bundle. Ordinary launches have no side effects.
const checkRoot = process.env.NATIVELY_RESUME_INSTALL_CHECK_ROOT;
if (checkRoot) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { app, BrowserWindow, ipcMain } = require('electron');
  const token = process.env.NATIVELY_RESUME_INSTALL_CHECK_TOKEN;
  if (!path.isAbsolute(checkRoot) || !token || !/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Invalid isolated installation check configuration.');
  }
  const root = fs.realpathSync(checkRoot);
  if (fs.readFileSync(path.join(root, '.installation-check-token'), 'utf8').trim() !== token) {
    throw new Error('Installation check directory token does not match.');
  }
  const paths = {
    appData: path.join(root, 'appData'),
    userData: path.join(root, 'appData', process.platform === 'win32' ? 'audiodg' : 'corespeechd'),
    sessionData: path.join(root, 'sessionData'),
    crashDumps: path.join(root, 'crashDumps'),
  };
  for (const [name, directory] of Object.entries(paths)) {
    fs.mkdirSync(directory, { recursive: true });
    app.setPath(name, directory);
  }
  process.env.APPDATA = paths.appData;
  process.env.LOCALAPPDATA = path.join(root, 'localAppData');
  fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true });
  const snapshot = () => ({
    pid: process.pid,
    executable: process.execPath,
    version: app.getVersion(),
    packaged: app.isPackaged,
    paths: Object.fromEntries(Object.keys(paths).map((name) => [name, app.getPath(name)])),
  });
  fs.writeFileSync(path.join(root, 'bootstrap.json'), JSON.stringify(snapshot(), null, 2));
  const originalHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => originalHandle(channel, channel === 'chat:select-resume' ? async (...args) => {
    fs.appendFileSync(path.join(root, 'resume-picker.jsonl'), JSON.stringify({ phase: 'requested' }) + '\n');
    const result = await handler(...args);
    fs.appendFileSync(path.join(root, 'resume-picker.jsonl'), JSON.stringify({
      phase: 'returned', success: result?.success === true, cancelled: result?.cancelled === true,
      hasError: Boolean(result?.error), characters: result?.attachment?.content?.length || 0,
    }) + '\n');
    setTimeout(async () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (new URL(window.webContents.getURL() || 'about:blank').searchParams.get('window') !== 'overlay') continue;
        const image = await window.webContents.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(path.join(root, 'resume-picker-result.png'), image.toPNG());
      }
    }, 1000);
    return result;
  } : handler);
  app.whenReady().then(() => {
    const quitRequest = path.join(root, 'quit-request');
    const captureRequest = path.join(root, 'capture-request');
    fs.watchFile(quitRequest, { interval: 250, persistent: false }, (stat) => {
      if (stat.mtimeMs > 0) app.quit();
    });
    fs.watchFile(captureRequest, { interval: 250, persistent: false }, async (stat) => {
      if (stat.mtimeMs === 0) return;
      for (const window of BrowserWindow.getAllWindows()) {
        if (new URL(window.webContents.getURL() || 'about:blank').searchParams.get('window') !== 'overlay') continue;
        const state = await window.webContents.executeJavaScript(`(() => {
          const widget = document.querySelector('[data-testid="chat-resume-attachment"]');
          return { present: Boolean(widget), buttons: widget ? [...widget.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.textContent) : [] };
        })()`);
        const image = await window.webContents.capturePage(undefined, { stayHidden: true });
        fs.writeFileSync(path.join(root, 'requested-overlay.png'), image.toPNG());
        fs.writeFileSync(path.join(root, 'requested-overlay-state.json'), JSON.stringify(state));
      }
    });
    app.on('quit', () => { fs.unwatchFile(quitRequest); fs.unwatchFile(captureRequest); });
    const capture = async (window) => {
      const image = await window.webContents.capturePage(undefined, { stayHidden: true });
      const file = `window-${window.id}.png`;
      fs.writeFileSync(path.join(root, file), image.toPNG());
      return file;
    };
    // A native chooser returning focus also records the resulting attachment UI.
    app.on('browser-window-focus', (_event, window) => {
      setTimeout(() => capture(window).catch(() => {}), 500);
    });
    // Defer until the original whenReady handlers have created their windows.
    setTimeout(async () => {
      const report = snapshot();
      for (const directory of Object.values(report.paths)) {
        const relative = path.relative(root, directory);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
          app.exit(1);
          return;
        }
      }
      report.windows = await Promise.all(BrowserWindow.getAllWindows().map(async (window) => ({
        id: window.id,
        visible: window.isVisible(),
        bounds: window.getBounds(),
        window: new URL(window.webContents.getURL() || 'about:blank').searchParams.get('window'),
        screenshot: await capture(window),
      })));
      fs.writeFileSync(path.join(root, 'ready.json'), JSON.stringify(report, null, 2));
    }, 3000);
    setTimeout(() => app.quit(), 10 * 60 * 1000).unref();
  });
}
