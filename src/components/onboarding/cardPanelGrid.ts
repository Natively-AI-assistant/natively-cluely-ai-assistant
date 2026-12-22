// src/components/onboarding/cardPanelGrid.ts
//
// The subtle grid of the permissions card's guide panel (PermissionsToaster.tsx),
// for the server notice card's colour panel (src/components/notices/) so the
// two inset panels read as the same object. The permissions card keeps its own
// copy of these values; ServerNoticeCard.test.mjs keeps the two equal.
//
// Off-white grey on a dark panel, a darker grey on a light one: a neutral rule
// either way rather than pure black/white at low alpha, which picked up the
// panel's tint and read slightly blue. No platform input.

import type React from 'react';

export const CARD_PANEL_GRID = {
  light: { opacity: 0.14, line: 'rgba(88, 90, 98, 0.55)' },
  dark: { opacity: 0.10, line: 'rgba(228, 229, 234, 0.42)' },
} as const;

/**
 * The grid layer: absolutely fills its (position: relative) panel, under the
 * panel's content. `lightSurface` is whether the panel itself is light.
 */
export function cardPanelGridStyle(lightSurface: boolean): React.CSSProperties {
  const g = CARD_PANEL_GRID[lightSurface ? 'light' : 'dark'];
  return {
    position: 'absolute', inset: 0, opacity: g.opacity,
    backgroundImage: `linear-gradient(${g.line} 1px, transparent 1px),
                                 linear-gradient(90deg, ${g.line} 1px, transparent 1px)`,
    backgroundSize: '24px 24px',
    pointerEvents: 'none',
  };
}
