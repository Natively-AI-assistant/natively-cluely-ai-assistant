import { LinuxStealthController, type StealthWindowOps } from './controller';
import { createGnomeShareDetector, isGnomeDesktop } from './gnomeShareDetector';
import { createKwinCaptureHiding } from './kwinCaptureHiding';
import { createPipeWireShareDetector } from './pipewireShareDetector';
import type { CaptureHiding, ShareDetector } from './types';

export { LinuxStealthController } from './controller';
export type { StealthWindowOps, Rect } from './controller';
export { LINUX_STEALTH_STATUS_LINE } from './types';
export type { LinuxStealthMode } from './types';

export interface LinuxStealthBackends {
    captureHiding: CaptureHiding | null;
    primary: ShareDetector | null;
    secondary: ShareDetector | null;
}

/**
 * Which layers each desktop gets. KDE: KWin capture hiding (Plasma 6.6+, else
 * falls through to detection), PipeWire detection. GNOME: Mutter's D-Bus
 * signal (earliest, says what is shared) plus PipeWire for shares already
 * running. Anything else: PipeWire only. Not Linux: nothing.
 *
 * TODO(linux): a phone / second-device view of answers (no overlay on the
 * shared machine at all) would be the strongest mode where none of these work.
 */
export function selectLinuxStealthBackends(platform: string, env: NodeJS.ProcessEnv): LinuxStealthBackends {
    if (platform !== 'linux') return { captureHiding: null, primary: null, secondary: null };
    const desktops = (env.XDG_CURRENT_DESKTOP ?? '').split(':');
    const kde = desktops.includes('KDE') && env.XDG_SESSION_TYPE === 'wayland';
    return {
        captureHiding: kde ? createKwinCaptureHiding() : null,
        primary: isGnomeDesktop(env) ? createGnomeShareDetector() : null,
        secondary: createPipeWireShareDetector(),
    };
}

export function createLinuxStealthController(opts: {
    platform?: string;
    env?: NodeJS.ProcessEnv;
    pid: number;
    ops: StealthWindowOps;
    onUnavailable: (reason: string) => void;
    log?: (msg: string) => void;
}): LinuxStealthController | null {
    const platform = opts.platform ?? process.platform;
    if (platform !== 'linux') return null;
    const backends = selectLinuxStealthBackends(platform, opts.env ?? process.env);
    return new LinuxStealthController({ pid: opts.pid, ...backends, ops: opts.ops, onUnavailable: opts.onUnavailable, log: opts.log });
}
