import { defaultExec } from '../linuxWm/exec';
import type { Exec } from '../linuxWm/types';

/**
 * GNOME names a shared monitor by connector ("eDP-1"); Electron's displays only
 * carry a friendly label ("Built-in display"). Mutter's DisplayConfig reports
 * each logical monitor's origin with the connectors it drives, so the shared
 * screen is the Electron display with that origin. Origins are distinct for
 * side-by-side screens; mirrored screens share one logical monitor (and one
 * Electron display), which is the right answer for them too.
 */
export function parseLogicalMonitorOrigin(json: string, connector: string): { x: number; y: number } | null {
    try {
        const parsed = JSON.parse(json) as { data?: unknown[] };
        const logical = parsed.data?.[2] as Array<[number, number, number, number, boolean, Array<[string, string, string, string]>]> | undefined;
        if (!Array.isArray(logical)) return null;
        const hit = logical.find((l) => Array.isArray(l?.[5]) && l[5].some((m) => m?.[0] === connector));
        return hit ? { x: hit[0], y: hit[1] } : null;
    } catch {
        return null;
    }
}

export async function mutterConnectorOrigin(connector: string, exec: Exec = defaultExec): Promise<{ x: number; y: number } | null> {
    const out = await exec(['busctl', '--user', '--json=short', 'call', 'org.gnome.Mutter.DisplayConfig',
        '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig', 'GetCurrentState']);
    return out ? parseLogicalMonitorOrigin(out, connector) : null;
}
