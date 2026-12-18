import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { defaultExec } from '../linuxWm/exec';
import type { Exec } from '../linuxWm/types';
import type { CaptureHiding } from './types';

/**
 * KDE Plasma 6.6+ (KWin commit 6e263a97, Nov 2025): Window.excludeFromCapture.
 * KWin's screencast simply does not draw an excluded window (FilteredSceneView
 * window filter), so a full-screen or region share shows what is behind it, not
 * a black box; transient popups/menus follow recursively. A KWin script may
 * write the property, so we load one over KWin's Scripting D-Bus API (the same
 * channel linuxWm/kwin.ts uses) and KEEP it loaded, so windows created later
 * (settings, model picker, notes) are excluded as they appear.
 *
 * READ, NOT TESTED: written from KWin's source; never run on a Plasma session.
 * enable() only resolves true when the script reports, through the user
 * journal (the only channel a script has), that the property exists. On older
 * KWin (no property) it resolves false and the controller falls back to share
 * detection.
 */
const MARK = 'NATIVELY_CAP';
const BUS = ['busctl', '--user', '--no-pager', 'call', 'org.kde.KWin'];

export function excludeScript(pid: number, nonce: string): string {
    const p = Math.trunc(pid);
    return `var probe = workspace.windowList().filter(function (w) { return w.pid === ${p}; });
var supported = probe.length > 0 && ("excludeFromCapture" in probe[0]);
function apply(w) { if (supported && w && w.pid === ${p}) { w.excludeFromCapture = true; } }
probe.forEach(apply);
workspace.windowAdded.connect(apply);
print(${JSON.stringify(`${MARK} ${nonce} `)} + (supported && probe.every(function (w) { return w.excludeFromCapture === true; })));`;
}

export function includeScript(pid: number): string {
    return `workspace.windowList().forEach(function (w) {
  if (w.pid === ${Math.trunc(pid)} && ("excludeFromCapture" in w)) { w.excludeFromCapture = false; }
});`;
}

/** true/false as the script printed it under `nonce`; null when nothing was printed yet. */
export function parseCapJournal(text: string, nonce: string): boolean | null {
    const prefix = `${MARK} ${nonce} `;
    const line = text.split('\n').reverse().find((l) => l.includes(prefix));
    if (!line) return null;
    return line.slice(line.indexOf(prefix) + prefix.length).trim() === 'true';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createKwinCaptureHiding(exec: Exec = defaultExec): CaptureHiding {
    let scriptName: string | null = null;
    let pid = 0;

    const load = async (source: string, name: string): Promise<boolean> => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-kwin-'));
        const file = path.join(dir, 'script.js');
        try {
            fs.writeFileSync(file, source, { mode: 0o600 });
            const loaded = await exec([...BUS, '/Scripting', 'org.kde.kwin.Scripting', 'loadScript', 'ss', file, name]);
            const id = loaded?.match(/^i\s+(-?\d+)/)?.[1];
            if (!id || id === '-1') return false;
            return (await exec([...BUS, `/Scripting/Script${id}`, 'org.kde.kwin.Script', 'run'])) !== null;
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
    const unload = (name: string) => exec([...BUS, '/Scripting', 'org.kde.kwin.Scripting', 'unloadScript', 's', name]);

    return {
        name: 'kwin',
        async enable(p) {
            pid = p;
            const nonce = randomBytes(6).toString('hex');
            const name = `natively-capture-${nonce}`;
            if (!(await load(excludeScript(p, nonce), name))) return false;
            scriptName = name;
            for (let i = 0; i < 4; i++) {
                await sleep(150);
                const text = await exec(['journalctl', '--user', '-o', 'cat', '--since', '-15s', '-t', 'kwin_wayland', '-t', 'kwin_x11']);
                const ok = text ? parseCapJournal(text, nonce) : null;
                if (ok !== null) {
                    if (!ok) await this.disable();
                    return ok;
                }
            }
            await this.disable();
            return false;
        },
        async disable() {
            if (scriptName) {
                await unload(scriptName);
                scriptName = null;
            }
            if (pid) {
                const nonce = randomBytes(6).toString('hex');
                const name = `natively-capture-off-${nonce}`;
                if (await load(includeScript(pid), name)) await unload(name);
            }
        },
    };
}
