import fs from 'node:fs';
import path from 'node:path';
import { defaultExec } from './exec';
import { createGnomeWm } from './gnome';
import { createHyprlandWm } from './hyprland';
import { createKwinWm } from './kwin';
import { createSwayWm } from './sway';
import type { Exec, LinuxWm, WmWindow } from './types';

export type { Exec, LinuxWm, WmWindow } from './types';

/** Which compositor adapter applies, from the environment. null = none (X11-only WMs, other OSes). */
export function detectWm(platform: string, env: NodeJS.ProcessEnv): LinuxWm['name'] | null {
    if (platform !== 'linux') return null;
    if (env.HYPRLAND_INSTANCE_SIGNATURE) return 'hyprland';
    if (env.SWAYSOCK) return 'sway';
    const desktops = (env.XDG_CURRENT_DESKTOP ?? '').split(':');
    if (desktops.includes('KDE')) return 'kwin';
    if (desktops.includes('GNOME')) return 'gnome';
    return null;
}

/**
 * Whether the overlay must be pinned through the compositor (adapter, GNOME
 * extension). Only for native Wayland windows: X11 windows, XWayland included,
 * get _NET_WM_STATE_ABOVE from Electron's own setAlwaysOnTop, which every X11
 * window manager (Mutter, KWin, ...) honours.
 */
export function needsCompositorPin(backend: 'x11' | 'wayland' | null): boolean {
    return backend === 'wayland';
}

export function createLinuxWm(
    platform: string = process.platform,
    env: NodeJS.ProcessEnv = process.env,
    exec: Exec = defaultExec,
): LinuxWm | null {
    switch (detectWm(platform, env)) {
        case 'kwin': return createKwinWm(exec);
        case 'sway': return createSwayWm(exec);
        case 'hyprland': return createHyprlandWm(exec);
        case 'gnome': return createGnomeWm(exec);
        default: return null;
    }
}

/** Adds the executable path/name the compositors do not report (via /proc). */
export function withExecutable(w: WmWindow, readlink: (p: string) => string = fs.readlinkSync): WmWindow {
    try {
        const exe = readlink(`/proc/${w.pid}/exe`);
        return { ...w, path: exe, owner: path.basename(exe) };
    } catch {
        return w;
    }
}

/**
 * MeetingDetector reads windows synchronously; the adapters are async, so this
 * keeps the latest snapshot. It reads ON DEMAND: get() returns the last snapshot
 * and, when it is older than `staleMs`, starts one refresh in the background. No
 * timer runs while nothing asks (the KWin adapter's channel is the user journal,
 * see kwin.ts: fewer reads, fewer window lists written there). get() is null
 * until the first read lands.
 */
export function startWindowPoller(
    wm: LinuxWm,
    staleMs = 10_000,
    now: () => number = Date.now,
): { get(): WmWindow[] | null; stop(): void } {
    let latest: WmWindow[] | null = null;
    let busy = false;
    let lastStart = -Infinity;
    let stopped = false;
    const refresh = async () => {
        busy = true;
        lastStart = now();
        try { latest = (await wm.listWindows())?.map((w) => withExecutable(w)) ?? null; } catch { latest = null; } finally { busy = false; }
    };
    return {
        get() {
            if (!stopped && !busy && now() - lastStart >= staleMs) void refresh();
            return latest;
        },
        stop() { stopped = true; },
    };
}
