// Windows CI fixture: two real Electron windows (one protected, one control)
// so ProctorSim can be pointed at actual Win32 windows on a Windows runner.
// Prints one JSON line, then stays alive until stdin closes.
import readline from 'node:readline';

const electron = await import('electron');
const api = electron.default ?? electron;
const { app, BrowserWindow } = api;

const W = 300;
const H = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hex = (buf) => (buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0))).toString();

app.whenReady().then(async () => {
  const make = async (x, protect, skipTaskbar) => {
    const win = new BrowserWindow({
      x, y: 120, width: W, height: H, show: false, frame: false,
      alwaysOnTop: true, focusable: false, skipTaskbar, hasShadow: false,
      backgroundColor: '#ff00ff',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><body style="margin:0;background:#ff00ff"></body>'));
    if (protect) win.setContentProtection(true);
    win.showInactive();
    return win;
  };
  const control = await make(80, false, false);
  const protectedWin = await make(420, true, true);
  await sleep(1000);
  console.log(JSON.stringify({
    ready: true,
    pid: process.pid,
    control: { hwnd: hex(control.getNativeWindowHandle()), bounds: control.getBounds() },
    protected: { hwnd: hex(protectedWin.getNativeWindowHandle()), bounds: protectedWin.getBounds() },
  }));
  readline.createInterface({ input: process.stdin }).on('close', () => app.exit(0));
}).catch((e) => {
  console.error('fixture failed', e?.stack ?? e);
  app.exit(2);
});
