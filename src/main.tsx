import React from "react"
import ReactDOM from "react-dom/client"
import "./index.css"
import "./overlayLavenderTheme.css"
import { THEME_CACHE_KEY, applyResolvedTheme } from "./lib/themeTransition.mjs"
import { createSwitchableTooltipGuard, installNativeTooltipGuard, shouldSuppressNativeTooltips } from "./lib/nativeTooltipGuard.mjs"
import { wireStealthTooltips } from "./lib/stealthTooltips.mjs"
import { installOrphanReleaseClick, shouldRecoverOrphanReleases } from "./lib/orphanReleaseGuard.mjs"
import { reportRendererError } from "./lib/rendererErrorReport.mjs"

// ── Renderer crash/hang diagnostics ─────────────────────────────────────────
// Surface uncaught errors and unhandled promise rejections through console.error
// so the main process's `console-message` listener (WindowHelper.attachRenderer-
// Diagnostics) forwards them to ~/Documents/natively_debug.log. Without this, an
// early renderer throw (before React mounts) leaves the user on a black/logo
// screen with NO trace anywhere. Registered FIRST so it also covers the theme/
// platform setup below. Each also goes to diagnostics as renderer_error
// (lib/rendererErrorReport.mjs: plain text, capped, never throws, no loop).
window.addEventListener('error', (event) => {
  const e = event.error;
  const where = `${event.filename ?? '?'}:${event.lineno ?? 0}:${event.colno ?? 0}`;
  // eslint-disable-next-line no-console
  console.error(`[renderer] window.onerror ${event.message} @ ${where}`, e?.stack ?? '');
  reportRendererError('onerror', event.error, { message: event.message });
});
window.addEventListener('unhandledrejection', (event) => {
  const r = event.reason;
  // eslint-disable-next-line no-console
  console.error('[renderer] unhandledrejection', r?.stack ?? r?.message ?? String(r));
  reportRendererError('unhandledrejection', event.reason);
});
// Positive "the bundle reached main.tsx" marker — distinguishes "JS never ran"
// (missing asset / CSP block) from "JS ran but hung later".
// eslint-disable-next-line no-console
console.log('[renderer] main.tsx evaluating');

const launcherIsolation = new URLSearchParams(window.location.search).get('isolate');

if (launcherIsolation === 'shell') {
  // eslint-disable-next-line no-console
  console.warn('[LeakTest] launcher shell isolation active — React root intentionally skipped');
} else {

// Set platform attribute synchronously — before React renders — so CSS selectors
// like html[data-platform="win32"] work immediately without a flash on first paint.
document.documentElement.setAttribute(
  'data-platform',
  window.electronAPI?.platform ?? (typeof process !== 'undefined' ? process.platform : '') ?? ''
);

// Which window this document is (?window=launcher|settings|overlay|…), exposed
// to CSS for chrome that differs per window — currently only the Windows/Linux
// corner radius, which is larger on the launcher. Set here, synchronously, for
// the same no-flash-on-first-paint reason as data-platform. No `?window=` tag
// means the launcher (see main.ts's default-launcher fallback).
document.documentElement.setAttribute(
  'data-window',
  new URLSearchParams(window.location.search).get('window') || 'launcher'
);

// The overlay's popover windows can lose a click's press on Windows (the release
// arrives, the press never does, so no click). Recover it; see orphanReleaseGuard.mjs.
if (shouldRecoverOrphanReleases(
  new URLSearchParams(window.location.search).get('window'),
  window.electronAPI?.platform ?? '',
)) {
  installOrphanReleaseClick(window);
}

// The overlay family never shows a native tooltip: it is a separate OS window
// outside the overlay's content protection, so it appears in screen shares.
// Installed before React mounts so no title survives the first commit.
// The launcher is capture-protected only in Undetectable mode, so it keeps its
// hover hints otherwise and strips them only while the mode is on.
const tooltipWindow = new URLSearchParams(window.location.search).get('window') || 'launcher';
if (shouldSuppressNativeTooltips(tooltipWindow)) {
  installNativeTooltipGuard(document.documentElement);
} else if (tooltipWindow === 'launcher') {
  const launcherTooltipGuard = createSwitchableTooltipGuard(document.documentElement);
  // A change event is newer than the initial read, so a late read loses.
  let undetectableEventSeen = false;
  window.electronAPI?.onUndetectableChanged?.((state) => {
    undetectableEventSeen = true;
    launcherTooltipGuard.setActive(state);
  });
  window.electronAPI?.getUndetectable?.()
    .then((state) => { if (!undetectableEventSeen) launcherTooltipGuard.setActive(state); })
    .catch(() => {});
}

// Custom (.t-tt) tooltips are in-DOM, so content protection already hides them
// from captures — but while undetectable nothing hover-revealed should render
// at all, in ANY window (overlay included: both overlay and meeting are usable
// mid-session, so no hint is worth even residual risk). Unlike the native
// guard above this is stealth-driven for every window, not per-route.
wireStealthTooltips(document.documentElement, window.electronAPI);

// Step 1: Apply cached theme synchronously — before React renders.
// This ensures useResolvedTheme()'s initial useState read sees the correct value.
const cachedTheme = localStorage.getItem(THEME_CACHE_KEY) as 'light' | 'dark' | null;
document.documentElement.setAttribute('data-theme', cachedTheme ?? 'dark');

// Step 2: Confirm/correct from main process (authoritative) and keep cache in sync.
if (window.electronAPI?.getThemeMode) {
  // The authoritative re-read is a correction to first paint, not a change the
  // user made — it snaps. Only a change event dissolves.
  window.electronAPI.getThemeMode().then(({ resolved }) => {
    applyResolvedTheme(resolved, { animate: false });
  }).catch(() => {});

  window.electronAPI?.onThemeChanged?.(({ resolved }) => {
    applyResolvedTheme(resolved);
  });
}

try {
  const rootEl = document.getElementById("root");
  if (!rootEl) {
    // eslint-disable-next-line no-console
    console.error('[renderer] FATAL: #root element not found — cannot mount React');
  } else {
    // ── Route split ───────────────────────────────────────────────────────
    // Every window loads this same entry with a different `?window=`. Mounting
    // `App` in all of them meant the 36px resize toggle evaluated
    // react-markdown, react-syntax-highlighter and KaTeX to render 30 DOM nodes
    // (measured 2026-09-03: overlay-toggle 52MB heap / 219 JS files, against
    // the launcher's 66MB / 218 for 784 nodes). The light routes get their own
    // root, imported dynamically so `App` is never even fetched for them.
    //
    // `App` is dynamic on the other branch for the same reason — a static
    // import here would bundle it into the entry chunk and undo the split.
    const root = ReactDOM.createRoot(rootEl);
    const windowParam = new URLSearchParams(window.location.search).get('window') ?? '';
    const LIGHT_ROUTES = ['overlay-pill', 'overlay-toggle', 'cropper', 'settings', 'model-selector', 'notes'];

    const mount = LIGHT_ROUTES.includes(windowParam)
      ? import('./AuxRoot').then(({ default: AuxRoot }) => (
          // No LanguageProvider: nothing on these routes uses i18n, and adding
          // a provider that does would pull it straight back in.
          <React.StrictMode>
            <AuxRoot route={windowParam as import('./AuxRoot').AuxRoute} />
          </React.StrictMode>
        ))
      : Promise.all([
          // The overlay needs the markdown surface, but nothing of the launcher (OverlayRoot.tsx).
          windowParam === 'overlay' ? import('./OverlayRoot') : import('./App'),
          import('./i18n').then(async (words) => { await words.loadStoredLanguage(); return words; }),
        ]).then(
          ([{ default: Root }, { LanguageProvider }]) => (
            <React.StrictMode>
              <LanguageProvider>
                <Root />
              </LanguageProvider>
            </React.StrictMode>
          ),
        );

    mount
      .then((tree) => {
        root.render(tree);
        // eslint-disable-next-line no-console
        console.log(`[renderer] React root render() dispatched (route=${windowParam || 'launcher(default)'})`);
      })
      .catch((err: any) => {
        // A failed route import is the same class of failure as a mount throw:
        // black screen with no trace unless it is logged here.
        // eslint-disable-next-line no-console
        console.error('[renderer] FATAL: route import failed', err?.stack ?? err?.message ?? String(err));
      });
  }
} catch (err: any) {
  // A throw here means the whole app failed to mount → black/logo screen.
  // Log it so the failure has a trace in natively_debug.log instead of nothing.
  // eslint-disable-next-line no-console
  console.error('[renderer] FATAL: React mount threw', err?.stack ?? err?.message ?? String(err));
}
}
