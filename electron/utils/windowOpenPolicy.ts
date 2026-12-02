// What a renderer's window.open / target="_blank" may do.
//
// Nothing in the app wants a second Electron window from a link: every
// window.open() caller is a fallback for electronAPI.openExternal. Without a
// handler, Electron opened a default BrowserWindow — its own taskbar button on
// Windows and no content protection, so it showed up even in undetectable mode
// and in screen shares. Every such request is now denied, and https links go
// to the default browser — the same rule as the 'open-external' IPC for web
// URLs. Pure module; wired through app.on('web-contents-created') in main.ts.

export function shouldOpenExternally(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

// What a renderer-started navigation ('will-navigate' / 'will-redirect') may
// do to its own window (audit 2026-12-02).
//
// Every window loads the app's one document (dist/index.html, or the Vite dev
// server in development) and nothing in the app moves a window to another
// page. A link without target="_blank" in an AI answer used to load that
// website INSIDE the window, with the preload still attached, so a link the
// model was tricked into writing gave an outside page window.electronAPI.
// Only a move within the same document is allowed: the same file (query and
// hash ignored, so a reload or a ?window= change still works) or, for the dev
// server, the same origin. Everything else is refused; main.ts sends https
// links to the default browser instead.
//
// The current URL is read from the window itself (webContents.getURL()), not
// rebuilt from startUrl: on Windows the two can differ in slashes, drive-letter
// case and %20, so file paths are compared decoded and case-insensitively.
export function isSameDocumentNavigation(currentUrl: string, targetUrl: string): boolean {
  let current: URL;
  let target: URL;
  try {
    current = new URL(currentUrl);
    target = new URL(targetUrl);
  } catch {
    return false;
  }
  if (current.protocol !== target.protocol) return false;
  if (current.protocol === 'file:') {
    const decode = (u: URL): string | null => {
      try {
        return decodeURIComponent(u.pathname).replace(/\\/g, '/').toLowerCase();
      } catch {
        return null;
      }
    };
    const a = decode(current);
    const b = decode(target);
    return a !== null && a === b && current.host.toLowerCase() === target.host.toLowerCase();
  }
  if (current.protocol === 'http:' || current.protocol === 'https:') {
    return current.origin === target.origin;
  }
  return false;
}
