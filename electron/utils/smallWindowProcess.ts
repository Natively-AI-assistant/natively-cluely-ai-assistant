// One page process for the small windows: pill, width toggle, quick settings,
// model picker and area cropper.
//
// Each had a renderer process of its own, about 30 MB apiece for a page of a
// few buttons (2026-12-29: pill and toggle from the start, the other three from
// the first meeting on). Electron puts a window into the process of another one
// only when that one's page opens it with window.open, so the pill is asked to:
// about:blank under a one-time name. Once that blank page is done, the window's
// own helper builds its BrowserWindow around it and loads into it as always.
// Not earlier: Electron counts a load as aborted when about:blank starts after it.
//
// The launcher and the meeting window keep processes of their own on purpose:
// neither may stall the other, or be stalled by a popup mounting.
//
// Whenever the pill cannot do it (not there, crashed, still loading, refuses,
// does not answer in time) the window is built as before, with its own process.
// So is one that replaces a crashed one: the pill is just being loaded again.
// NATIVELY_SMALL_WINDOWS_SHARED=0 switches the sharing off.
//
// No platform branch: the same Electron calls on macOS and Windows.

import { randomUUID } from 'node:crypto';
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, WebContents, WebPreferences, WindowOpenHandlerResponse } from 'electron';

/** How long the pill may take before the window gets a process of its own. */
export const SMALL_WINDOW_WAIT_MS = 1000;

export interface SmallWindow {
  name: string;
  /** What the helper's own BrowserWindow asks for; the page is created with it. */
  webPreferences: WebPreferences;
  /** Is it still missing? Asked again just before it is built. */
  needed(): boolean;
  /** Builds it around `page`, or with a process of its own. */
  build(page?: WebContents): unknown;
}

/**
 * A window's settings, around the page it was given if there is one.
 *
 * `webPreferences` is always a copy: Electron keeps the given page inside that
 * object, unseen, and the next window made with the same object gets the same,
 * by then dead, page. (`webContents` is what Electron's own window.open handler
 * passes; its types leave it out.)
 */
export function aroundPage(settings: BrowserWindowConstructorOptions, page?: WebContents): BrowserWindowConstructorOptions {
  const own = { ...settings, webPreferences: { ...settings.webPreferences } };
  return page ? ({ ...own, webContents: page } as BrowserWindowConstructorOptions) : own;
}

export interface SmallWindowProcessOptions {
  /** The app is ending. A window built after Electron told all others to close keeps it running, with nothing on the screen. */
  quitting?: () => boolean;
  waitMs?: number;
  enabled?: boolean;
}

export class SmallWindowProcess {
  private readonly waitMs: number;
  private readonly enabled: boolean;
  private readonly quitting: () => boolean;
  /** Asked of the pill and not answered yet, by one-time name. */
  private readonly asked = new Map<string, { hostId: number; window: SmallWindow; give: (page: WebContents) => void }>();

  constructor(private readonly host: () => BrowserWindow | null, options: SmallWindowProcessOptions = {}) {
    this.waitMs = options.waitMs ?? SMALL_WINDOW_WAIT_MS;
    this.enabled = options.enabled ?? process.env.NATIVELY_SMALL_WINDOWS_SHARED !== '0';
    this.quitting = options.quitting ?? (() => false);
  }

  /** Builds the window beside the pill, or by itself when that does not work. */
  public open(window: SmallWindow): void {
    if (this.quitting() || !window.needed()) return;
    const host = this.enabled ? this.readyHost() : null;
    if (!host) { window.build(); return; }

    const page = host.webContents;
    const name = `small-${randomUUID()}`;
    let settled = false;
    let given: WebContents | null = null;
    // The app is ending, or the pill's window went away with the meeting window:
    // none may come up in the middle of that. The next click builds it.
    const wanted = () => !this.quitting() && window.needed() && !host.isDestroyed();
    const close = () => setImmediate(() => { if (given && !given.isDestroyed()) given.close(); });
    /** Once: around the page, or without one. */
    const finish = (around: WebContents | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this.asked.delete(name);
      const build = wanted(); // no: built meanwhile by a click, for one
      if (!around || !build) close();
      if (!build) return;
      if (!around) { window.build(); return; }
      try {
        // Electron does not apply this one to a page it is given.
        if (window.webPreferences.backgroundThrottling === false) around.setBackgroundThrottling(false);
        window.build(around);
      } catch (e) {
        console.error(`[SmallWindowProcess] ${window.name} could not be built beside the pill:`, e);
        close();
        setImmediate(() => { if (wanted()) window.build(); });
      }
    };
    const ownProcess = () => finish(null);
    const give = (page: WebContents) => {
      given = page;
      if (settled) { close(); return; }
      page.once('did-stop-loading', () => finish(page.isDestroyed() || page.isCrashed() ? null : page));
      page.once('destroyed', ownProcess);
    };
    const timer = setTimeout(ownProcess, this.waitMs);
    timer.unref?.();
    this.asked.set(name, { hostId: page.id, window, give });
    // `true`: as if from a click, or the page's popup blocker may refuse.
    page.executeJavaScript(`!!window.open('about:blank', ${JSON.stringify(name)})`, true).then(
      (opened) => { if (!opened) ownProcess(); },
      ownProcess,
    );
  }

  /**
   * For the app's one window.open rule (main.ts): the answer to a request made
   * by open(), or null for every other one, which stays denied.
   */
  public answer(contents: Pick<WebContents, 'id'>, details: Pick<HandlerDetails, 'url' | 'frameName'>): WindowOpenHandlerResponse | null {
    const request = this.asked.get(details.frameName);
    if (!request || request.hostId !== contents.id || details.url !== 'about:blank') return null;
    this.asked.delete(details.frameName);
    const { window, give } = request;
    if (this.quitting() || !window.needed()) return { action: 'deny' };
    return {
      action: 'allow',
      // The pill goes with the meeting window; these close by their own rules.
      outlivesOpener: true,
      overrideBrowserWindowOptions: { transparent: true, backgroundColor: '#00000000', webPreferences: { ...window.webPreferences } },
      createWindow: (options) => {
        const page = (options as { webContents?: WebContents }).webContents as WebContents;
        give(page);
        return page;
      },
    };
  }

  /** The pill, when its page can open a window right now. */
  private readyHost(): BrowserWindow | null {
    try {
      const host = this.host();
      if (!host || host.isDestroyed()) return null;
      const page = host.webContents;
      if (page.isDestroyed() || page.isCrashed() || page.isLoading() || !/[?&]window=/.test(page.getURL())) return null;
      return host;
    } catch {
      return null; // torn down between the reads
    }
  }
}
