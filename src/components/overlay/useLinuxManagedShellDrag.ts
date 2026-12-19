import { useEffect, useState, type RefObject } from 'react';
import { isLinux } from '../../utils/platformUtils';
import { startsShellDrag } from '../../lib/linuxOverlayGroupSync.mjs';

/**
 * Linux (X11/XWayland) only: drag the overlay BOX the way the pill is dragged
 * on Windows. Main moves the whole group and clamps it into the work area on
 * every frame, so the box never crosses the screen edge mid-drag. Returns true
 * while active; the caller then turns the shell's OS drag region off
 * (data-overlay-group-drag-managed, see index.css). Always false on macOS and
 * Windows, and on native Wayland (main reports managed=false there).
 */
export function useLinuxManagedShellDrag(rootRef: RefObject<HTMLElement | null>): boolean {
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!isLinux) return;
    let alive = true;
    window.electronAPI
      ?.isOverlayGroupDragManaged?.()
      .then((v) => {
        if (alive) setActive(!!v);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!active || !el) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let pending: { dx: number; dy: number } | null = null;
    let frame = 0;

    const flush = () => {
      frame = 0;
      const next = pending;
      pending = null;
      if (next) window.electronAPI?.sendOverlayGroupDrag?.({ ...next, phase: 'move' }).catch(() => {});
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !startsShellDrag(e.target as Element | null)) return;
      dragging = true;
      startX = e.screenX;
      startY = e.screenY;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Capture is an optimisation; the listeners still work without it.
      }
      window.electronAPI?.sendOverlayGroupDrag?.({ phase: 'start' }).catch(() => {});
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      // TOTAL offset from the drag's start (main anchors on the start origin).
      pending = { dx: e.screenX - startX, dy: e.screenY - startY };
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const onPointerEnd = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      flush();
      window.electronAPI?.sendOverlayGroupDrag?.({ phase: 'end' }).catch(() => {});
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerEnd);
    el.addEventListener('pointercancel', onPointerEnd);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerEnd);
      el.removeEventListener('pointercancel', onPointerEnd);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [active, rootRef]);

  return active;
}
