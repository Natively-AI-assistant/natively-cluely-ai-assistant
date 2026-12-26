/**
 * This computer, for the reports (computerCore.mjs says what and why).
 *
 * Read once: a processor or the memory installed does not change in a run. The
 * graphics name comes later, from a window (askWindowForGraphics). On globalThis,
 * because TelemetryService is inlined into more than one bundle.
 */
import os from 'os';
import { computerFields, graphicsName, memoryFields } from './computerCore.mjs';

export type ComputerFields = ReturnType<typeof computerFields>;
export type MemoryFields = ReturnType<typeof memoryFields>;
export interface ThisComputer { fields: ComputerFields; totalMem: number }

const attempt = <T>(fn: () => T): T | undefined => { try { return fn(); } catch { return undefined; } };
const held = globalThis as unknown as { __nativelyComputerV1__?: ThisComputer };

/** Never throws. */
export function thisComputer(): ThisComputer {
  return (held.__nativelyComputerV1__ ??= {
    fields: attempt(() => computerFields({
      platform: process.platform,
      // Electron's own. Without it (a plain Node test) macOS has no version to say; Node's is the kernel's.
      version: attempt(() => process.getSystemVersion()) ?? (process.platform === 'win32' ? os.release() : undefined),
      edition: attempt(() => os.version()), cpus: os.cpus(), totalMem: os.totalmem(),
    })) ?? {},
    totalMem: attempt(() => os.totalmem()) ?? 0,
  });
}

/** What the window said its graphics card is; on every report from here on. */
export function noteGraphics(renderer: unknown): void {
  const name = attempt(() => graphicsName(renderer));
  if (name) thisComputer().fields.gpu_name = name;
}

/** How much memory the system can still hand out, now. A cheap system call, no process started. Nothing outside Electron. */
export function memoryNow(): MemoryFields {
  return attempt(() => memoryFields(process.getSystemMemoryInfo())) ?? {};
}

/** The parts of a BrowserWindow this needs. */
interface AskableWindow {
  isDestroyed(): boolean;
  webContents: { isDestroyed(): boolean; isLoading(): boolean; executeJavaScript(code: string): Promise<unknown> };
}

// The name every web page can read. app.getGPUInfo('complete') has it too, but on
// Windows that starts one more graphics process to look at the drivers, and a bad
// driver would crash it. The context is given back at once; low-power, so a laptop
// with two cards does not wake the large one.
const ASK = `(() => {
  const gl = document.createElement('canvas').getContext('webgl', { powerPreference: 'low-power' });
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
})()`;

/** The graphics card as a window's own drawing sees it, or undefined. Never throws, never waits longer than `ms`. */
export async function askWindowForGraphics(win: AskableWindow | null | undefined, ms = 5_000): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isLoading()) return undefined;
    const said = await Promise.race([
      win.webContents.executeJavaScript(ASK),
      new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); }),
    ]);
    return typeof said === 'string' && said ? said : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
