// Sends what settings, windows and shortcuts say (settingsDiffCore.mjs,
// windowsShortcutsCore.mjs, which decide what goes and why). One call per event,
// with its name written out, so the catalogue test can read what is sent.
//
// Window, shortcut and settings code calls in here, some of it many times a
// minute. Each call is a comparison in the core; an event that goes is decided
// (and its `by` read) at once and written on the next turn of the event loop
// (setImmediate), so the caller's show, hide, toggle or registration returns
// before any file is touched. Nothing here throws, changes a window or a
// shortcut, or reads a window's title, a display's name or id, or a file path.
//
// No electron import at run time: the windows and the screen come in as
// arguments, so the tests can bundle this file.

import type { BrowserWindow, Screen, WebContents } from 'electron';
import { secondsSince } from '../../diagnostics/crashReportsCore.mjs';
import { telemetryService } from './TelemetryService';
import { settingChange, type SettingChangedBy, type SettingName } from './settingsDiffCore.mjs';
import {
  createShortcutReporter,
  createWindowSignals,
  isCrashReason,
  offEveryDisplay,
  rendererWindowName,
} from './windowsShortcutsCore.mjs';
import { acceleratorToWin32Chord } from '../winChord';
import { customProviderIsLocal } from '../../llm/visionCapability';

function send(name: string, properties: Record<string, unknown>): void {
  switch (name) {
    case 'setting_changed': return telemetryService.track({ name: 'setting_changed', properties });
    case 'overlay_visibility': return telemetryService.track({ name: 'overlay_visibility', properties });
    case 'click_through': return telemetryService.track({ name: 'click_through', properties });
    case 'overlay_offscreen': return telemetryService.track({ name: 'overlay_offscreen', properties });
    case 'displays_changed': return telemetryService.track({ name: 'displays_changed', properties });
    case 'renderer_unresponsive': return telemetryService.track({ name: 'renderer_unresponsive', properties });
    case 'renderer_responsive': return telemetryService.track({ name: 'renderer_responsive', properties });
    // A crash is an unexpected failure (Sentry, on our server); a clean exit or a kill is not.
    case 'renderer_gone': return telemetryService.track({ name: 'renderer_gone', ...(isCrashReason(properties.reason) ? { status: 'error' } : {}), properties });
    case 'shortcuts_registered': return telemetryService.track({ name: 'shortcuts_registered', properties });
    // Expected (the catalogue says so): another app holding a key is not a bug, and never reaches Sentry.
    case 'shortcut_refused': return telemetryService.track({ name: 'shortcut_refused', properties });
  }
}

/** Written on the next turn of the event loop: off the window's or the shortcut's own call. */
function later(name: string, properties: Record<string, unknown>): void {
  try {
    const handle = setImmediate(() => { try { send(name, properties); } catch { /* never */ } });
    handle.unref?.();
  } catch { /* never into window code */ }
}

// ── Settings (B3) ────────────────────────────────────────────────────────────

let changingBy: SettingChangedBy = 'app';

/**
 * Runs the user's own change: a setting it changes is told `by: 'user'`. Every
 * other change is the app's. `fn` must be synchronous: the mark is gone when it
 * returns, so nothing after an await reads it.
 */
export function asUser<T>(fn: () => T): T {
  const before = changingBy;
  changingBy = 'user';
  try {
    return fn();
  } finally {
    changingBy = before;
  }
}

/** One `setting_changed` when the setting, as the event names it, changed. Values as the code holds them (settingsDiffCore.mjs). */
export function tellSettingChange(setting: SettingName, from: unknown, to: unknown, by?: SettingChangedBy): void {
  try {
    const props = settingChange(setting, from, to, by ?? changingBy);
    if (props) later('setting_changed', props);
  } catch { /* never into settings code */ }
}

/** CredentialsManager's stored fields for the two routes, as they are on disk (never through a getter: getSttProvider saves). */
export interface RouteSettings {
  defaultModel?: string;
  sttProvider?: string;
  customProviders?: Array<{ id: string; curlCommand?: string; localOnly?: boolean }>;
  curlProviders?: Array<{ id: string; curlCommand?: string }>;
}
type RouteInputs = { model: string; local: boolean; stt: string };

let routes: RouteInputs | null = null;
let tellingRoutes = false;

function routeInputs(now: RouteSettings): RouteInputs {
  // The same fallbacks as getDefaultModel and getSttProvider.
  const model = now.defaultModel || 'gemini-3.1-flash-lite';
  const stt = now.sttProvider || 'none';
  let local = false;
  try {
    const endpoint = [...(now.curlProviders || []), ...(now.customProviders || [])].find((p) => p && p.id === model);
    local = endpoint ? customProviderIsLocal(endpoint) : false;
  } catch { local = false; }
  return { model, local, stt };
}

/**
 * The AI and speech routes as loaded: the baseline, never sent. Called after
 * CredentialsManager loads, so loading the settings is not a change.
 */
export function primeRoutes(now: RouteSettings): void {
  try { routes = routeInputs(now); } catch { /* never */ }
}

/**
 * The routes now, after a write (CredentialsManager.saveCredentials): one
 * `setting_changed` per route that moved since the last call. Without a
 * baseline this only takes one. A save it causes itself (the speech self-heal)
 * is not told twice.
 */
export function tellRoutes(now: RouteSettings): void {
  if (tellingRoutes) return;
  tellingRoutes = true;
  try {
    const next = routeInputs(now);
    const before = routes;
    routes = next;
    if (!before) return;
    tellSettingChange('ai_route', { model: before.model, local: before.local }, { model: next.model, local: next.local });
    tellSettingChange('stt_route', before.stt, next.stt);
  } catch {
    /* never into credentials code */
  } finally {
    tellingRoutes = false;
  }
}

// ── Windows (C3) ─────────────────────────────────────────────────────────────

let overlayWindow: BrowserWindow | null = null;
let screenApi: Pick<Screen, 'getAllDisplays' | 'getPrimaryDisplay'> | null = null;

/** Where the visible overlay is: on a screen or off every one. Read on the next turn, never while it is hidden. */
function checkOverlayPlacementSoon(): void {
  try {
    const handle = setImmediate(() => {
      try {
        const win = overlayWindow;
        if (!win || win.isDestroyed() || !win.isVisible() || !screenApi) return;
        signals.overlayPlacement(offEveryDisplay(win.getBounds(), screenApi.getAllDisplays()));
      } catch { /* never */ }
    });
    handle.unref?.();
  } catch { /* never */ }
}

const signals = createWindowSignals({
  emit: later,
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
  readDisplays: () => (screenApi ? { count: screenApi.getAllDisplays().length, primaryScale: screenApi.getPrimaryDisplay().scaleFactor } : null),
  afterDisplays: checkOverlayPlacementSoon,
});

/**
 * The overlay window, once at its creation: kept for the off-screen check, and
 * its state then (hidden) is the baseline. No listener: the window's own
 * 'show'/'hide' events also fire on macOS when it is covered or uncovered (a
 * screen lock, display sleep), which is not the overlay being shown or hidden.
 */
export function watchOverlayWindow(win: BrowserWindow): void {
  try {
    overlayWindow = win;
    signals.primeOverlayVisibility(win.isVisible());
  } catch { /* never into window creation */ }
}

/**
 * The app just showed the overlay (WindowHelper's show paths, after the call).
 * One overlay_visibility on a real change, and the off-screen check on the next turn.
 */
export function tellOverlayShown(): void {
  signals.overlayVisibility(true);
  checkOverlayPlacementSoon();
}

/** The app just hid the overlay (WindowHelper's hide paths, after the call). */
export function tellOverlayHidden(): void {
  signals.overlayVisibility(false);
}

/** Click-through is on or off now (AppState.setOverlayMousePassthrough, after a change). */
export function tellClickThrough(on: boolean): void {
  signals.clickThrough(on);
}

/** A window stopped answering ('unresponsive'). `tag` is its `?window=` name. */
export function tellUnresponsive(tag: string): void {
  signals.unresponsive(tag);
}

/** It answers again ('responsive'). */
export function tellResponsive(tag: string): void {
  signals.responsive(tag);
}

/** It loaded again or closed: a hang before that is over. */
export function forgetHang(tag: string): void {
  signals.rendererReset(tag);
}

/** The process each page last loaded in: once it has died, Electron no longer says. */
const pageProcess = new WeakMap<object, number>();
/** Since when a page has its present process, and whether it finished loading in it. */
const pageLife = new WeakMap<object, { since: number; loaded: boolean }>();
let lastGone = { pid: 0, at: 0 };
/** Its windows are told one after the other; later the system may give the number to another process. */
const SAME_DEATH_MS = 5_000;

/** From a page's creation on. */
export function watchRendererProcess(contents: Pick<WebContents, 'on' | 'getOSProcessId'>): void {
  try {
    pageLife.set(contents, { since: Date.now(), loaded: false });
    contents.on('did-finish-load', () => {
      const life = pageLife.get(contents);
      if (life) life.loaded = true;
      try { pageProcess.set(contents, contents.getOSProcessId()); } catch { /* then each window is told */ }
    });
  } catch { /* never into the window's creation */ }
}

/**
 * A renderer died (app 'render-process-gone'). Only the `?window=` name of its address is read. The small windows
 * share a process (utils/smallWindowProcess.ts) and Electron tells each of them: that is one crash, told once.
 */
export function tellRendererGone(url: unknown, details: unknown, contents?: object | null): void {
  try {
    const pid = (contents && pageProcess.get(contents)) || 0, now = Date.now();
    const life = contents ? pageLife.get(contents) : undefined;
    // Loaded again, it lives in a new process.
    if (contents) pageLife.set(contents, { since: now, loaded: false });
    if (pid && pid === lastGone.pid && now - lastGone.at < SAME_DEATH_MS) return;
    lastGone = { pid, at: now };
    signals.rendererGone(rendererWindowName(url), details, {
      lived_sec: secondsSince(life?.since, now), loaded: life?.loaded, run_sec: secondsSince(now - process.uptime() * 1000, now),
    });
  } catch { /* never into crash recovery */ }
}

/**
 * The displays: the baseline now, then one `displays_changed` for each burst of
 * changes that moved their number or the main display's scale, and an off-screen
 * check of the visible overlay once the burst is over. Listeners only.
 */
export function watchDisplays(screen: Screen): void {
  try {
    screenApi = screen;
    signals.primeDisplays();
    const changed = () => signals.displaysChanged();
    screen.on('display-added', changed);
    screen.on('display-removed', changed);
    // Fires for work-area changes too (a taskbar or Dock shown, a window dragged
    // across screens on Windows): only a new scale counts.
    screen.on('display-metrics-changed', (_event, _display, metrics: string[]) => {
      if (Array.isArray(metrics) && metrics.includes('scaleFactor')) changed();
    });
  } catch { /* never into startup */ }
}

// ── Shortcuts (C3) ───────────────────────────────────────────────────────────

/** The reporter for one platform (tests pass 'darwin' and 'win32'; the app passes its own). */
export function shortcutReporterFor(platform: string) {
  return createShortcutReporter({ emit: later, platform });
}
const shortcuts = shortcutReporterFor(process.platform);

/** KeybindManager.registerGlobalShortcuts begins a full pass. */
export function shortcutPassBegins(): void {
  shortcuts.beginPass();
}

/** It ended (after the meeting-only probes). The first one sends shortcuts_registered. */
export function shortcutPassEnds(): void {
  shortcuts.endPass();
}

/** The system's verdict on one shortcut (KeybindManager.markRegistration). Its cost when nothing goes: a Map lookup. */
export function shortcutVerdict(action: string, accelerator: string, ok: boolean): void {
  try {
    shortcuts.verdict(action, accelerator, ok, () => ({ guardEnabled: guardIsOn(), inGuardTable: inGuardTable(action, accelerator) }));
  } catch { /* never into shortcut code */ }
}

/** Settings › Keyboard guard (Windows), on unless the user turned it off (main.ts enables it the same way). */
function guardIsOn(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../SettingsManager').SettingsManager.getInstance().get('stealthShortcutGuard') !== false;
  } catch { return false; }
}

/** The guard's chord table takes this combination (winChord.ts). */
function inGuardTable(action: string, accelerator: string): boolean {
  try { return acceleratorToWin32Chord(accelerator, action) !== null; } catch { return false; }
}
