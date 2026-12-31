import { useEffect, useState } from 'react';
import { OVERLAY_OPACITY_DEFAULT, clampOverlayOpacity, getDefaultOverlayOpacity } from '../lib/overlayAppearance';

const STORED = 'natively_overlay_opacity';

/** The overlay's opacity: what the user set, else the usual one of the colour theme. */
export function useOverlayOpacity(): number {
  const [opacity, setOpacity] = useState<number>(() => {
    const stored = localStorage.getItem(STORED);
    const parsed = stored ? parseFloat(stored) : NaN;
    // A missing value, or the old default (0.65), was not set by the user.
    const isUserSet = Number.isFinite(parsed) && parsed !== OVERLAY_OPACITY_DEFAULT;
    return isUserSet ? clampOverlayOpacity(parsed) : getDefaultOverlayOpacity();
  });
  useEffect(() => window.electronAPI?.onOverlayOpacityChanged?.((next) => setOpacity(next)), []);
  useEffect(() => window.electronAPI?.onThemeChanged?.(() => {
    if (!localStorage.getItem(STORED)) setOpacity(getDefaultOverlayOpacity());
  }), []);
  return opacity;
}
