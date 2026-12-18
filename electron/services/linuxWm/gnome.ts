import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Exec, LinuxWm } from './types';

/**
 * GNOME (Mutter) gives Wayland clients no way to ask for "above", and no
 * scripting interface either. The only route is code inside the Shell: the
 * small extension shipped in assets/linux/gnome-shell-extension, which exposes
 * MakeAbove(pid, title) on the session bus. It must be enabled by the user
 * (gnome-extensions enable, then log out and in on Wayland); until then every
 * call fails and the overlay behaves as before.
 *
 * No window list: the extension deliberately exposes no way to read other
 * windows' titles, so meeting detection on GNOME is unchanged (listWindows
 * returns null and the caller falls back as it did with no adapter).
 */
export const GNOME_EXTENSION_UUID = 'natively-pin@natively.app';

const CALL = ['busctl', '--user', '--no-pager', 'call', 'org.gnome.Shell', '/app/natively/Pin', 'app.natively.Pin', 'MakeAbove', 'us'];

export const GNOME_SETUP_HINT =
    `GNOME: to keep the overlay on top during click-through, run \`gnome-extensions enable ${GNOME_EXTENSION_UUID}\`, then log out and back in.`;

/** busctl prints the reply as `u <count>`; pinned windows, or null on a malformed reply. */
export function parseMakeAboveReply(text: string): number | null {
    const m = text.trim().match(/^u\s+(\d+)$/);
    return m ? Number(m[1]) : null;
}

export function createGnomeWm(exec: Exec): LinuxWm {
    return {
        name: 'gnome',
        setupHint: GNOME_SETUP_HINT,
        async listWindows() {
            return null;
        },
        async setAlwaysOnTop(pid, title) {
            // busctl takes each argument verbatim (no GVariant text parsing), so the title needs no quoting.
            const out = await exec([...CALL, String(Math.trunc(pid)), title]);
            const n = out === null ? null : parseMakeAboveReply(out);
            return n !== null && n > 0;
        },
    };
}

export type InstallResult = 'installed' | 'updated' | 'current' | 'failed';

/** User extension dir per the XDG base-dir spec ($XDG_DATA_HOME/gnome-shell/extensions). */
export function userExtensionDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
    const dataHome = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
    return path.join(dataHome, 'gnome-shell', 'extensions', GNOME_EXTENSION_UUID);
}

function metadataVersion(dir: string): number | null {
    try {
        const v = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8')).version;
        return typeof v === 'number' ? v : null;
    } catch {
        return null;
    }
}

/**
 * Copies the bundled extension into the user's extension dir when it is missing
 * or older. Installing does not enable it: the Shell only runs it after
 * `gnome-extensions enable` (and, on Wayland, a new session).
 */
export function installGnomeExtension(srcDir: string, destDir: string): InstallResult {
    const want = metadataVersion(srcDir);
    if (want === null) return 'failed';
    const have = metadataVersion(destDir);
    if (have !== null && have >= want) return 'current';
    try {
        fs.mkdirSync(destDir, { recursive: true });
        for (const f of ['metadata.json', 'extension.js']) fs.copyFileSync(path.join(srcDir, f), path.join(destDir, f));
        return have === null ? 'installed' : 'updated';
    } catch {
        return 'failed';
    }
}
