import { app } from 'electron';
import { resolveLinuxDisplayBackend } from '../../src/lib/linuxPlatformPolicy.mjs';

/**
 * The display backend this process really runs on: 'x11' (including XWayland,
 * --ozone-platform=x11), 'wayland', or null off Linux. Reads the live
 * ozone-platform switch, so it stays right if startup code appends it.
 */
export function linuxDisplayBackend(): 'x11' | 'wayland' | null {
  return resolveLinuxDisplayBackend(
    process.platform,
    app.commandLine.getSwitchValue('ozone-platform'),
    process.env,
  );
}

/** True only on Linux when windows are X11 windows (plain X11 or XWayland). */
export function isLinuxX11Backend(): boolean {
  return linuxDisplayBackend() === 'x11';
}
