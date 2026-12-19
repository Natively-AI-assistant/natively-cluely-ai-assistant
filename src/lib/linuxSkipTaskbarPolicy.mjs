// Linux X11/XWayland only: keep the overlay chrome (box, pill, toggle, popover
// catcher) out of GNOME's Activities overview and Alt+Tab.
//
// Those windows are created with skipTaskbar: true, but under
// --ozone-platform=x11 Electron never sends the EWMH request for it (measured:
// setSkipTaskbar() emits no _NET_WM_STATE message, while setAlwaysOnTop()
// does), so GNOME lists them as ordinary windows and the overview spreads the
// box and the pill apart. We send the request ourselves:
// _NET_WM_STATE add SKIP_TASKBAR + SKIP_PAGER, which GNOME honours.
//
// Native Wayland, macOS and Windows are untouched (their skipTaskbar works or
// has its own path).

export const NET_WM_STATE_ADD = 1;
// EWMH source indication: 1 = a normal application.
export const NET_WM_SOURCE_APPLICATION = 1;
export const SKIP_TASKBAR_ATOM_NAMES = ['_NET_WM_STATE', '_NET_WM_STATE_SKIP_TASKBAR', '_NET_WM_STATE_SKIP_PAGER'];

export function wantsLinuxX11SkipTaskbar(platform, backend) {
  return platform === 'linux' && backend === 'x11';
}

/** ClientMessage data for "_NET_WM_STATE add skipTaskbar, skipPager". */
export function skipTaskbarMessageData(skipTaskbarAtom, skipPagerAtom) {
  return [NET_WM_STATE_ADD, skipTaskbarAtom >>> 0, skipPagerAtom >>> 0, NET_WM_SOURCE_APPLICATION, 0];
}
