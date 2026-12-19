// _GTK_FRAME_EXTENTS for the overlay window (Linux X11/XWayland only).
//
// The overlay window is wider than its visible panel: transparent gutters
// (about 64 px each side while collapsed, OVERLAY_PANEL_INSET top/bottom).
// GNOME keeps the WHOLE window inside the work area when the app moves it, so
// without a hint the box stops a gutter short of the left/right screen edges.
// _GTK_FRAME_EXTENTS tells the window manager those gutters are invisible,
// and GNOME then measures the visible panel (tested: x=3 and x=1252 kept).

/** Only with X11 windows on Linux; never on macOS, Windows or native Wayland. */
export function wantsLinuxFrameExtents(platform, backend) {
  return platform === 'linux' && backend === 'x11';
}

/**
 * The four extents [left, right, top, bottom] in PHYSICAL pixels, as the
 * property expects, from the live layout in DIP:
 *   width          overlay window width (DIP)
 *   panelLeft      renderer-streamed panel left edge, px from the window's left
 *                  (null: panel centred, mirror the right gutter)
 *   panelRight     renderer-streamed panel right edge
 *   inset          the panel's top/bottom inset inside the window (OVERLAY_PANEL_INSET)
 *   scale          the display's scale factor (X11 window pixels per DIP)
 * Values are clamped to the window and rounded; a degenerate layout gives zeros.
 */
export function overlayFrameExtents({ width, panelLeft, panelRight, inset, scale }) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(panelRight)) return [0, 0, 0, 0];
  const right = Math.min(Math.max(panelRight, 0), width);
  const left = panelLeft == null || !Number.isFinite(panelLeft) ? Math.max(0, width - right) : Math.min(Math.max(panelLeft, 0), right);
  const gutterRight = width - right;
  const v = Math.max(0, Number.isFinite(inset) ? inset : 0);
  return [left, gutterRight, v, v].map((d) => Math.max(0, Math.round(d * s)));
}

export function sameExtents(a, b) {
  return !!a && !!b && a.length === 4 && b.length === 4 && a.every((v, i) => v === b[i]);
}
