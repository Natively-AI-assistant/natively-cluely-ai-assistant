export interface Rect { x: number; y: number; width: number; height: number }
export interface PillGeometry { panelCentre: number; pillWidth: number; pillHeight: number; pillGap: number; panelInset: number }
export function sameBounds(a: Rect | undefined | null, b: Rect | undefined | null, tolerance?: number): boolean;
export function pillOffsetFromOverlay(g: PillGeometry): { dx: number; dy: number };
export function overlayPositionFromPill(pill: { x: number; y: number }, g: PillGeometry): { x: number; y: number };
export function pillPositionFromOverlay(overlay: { x: number; y: number }, g: PillGeometry): { x: number; y: number };
export interface LinuxOverlayGroupSync {
  noteSet(win: object, bounds: Rect): void;
  isEcho(win: object, bounds: Rect): boolean;
  shouldSet(current: Rect, target: Rect): boolean;
  overlayPositionFromPill(pill: { x: number; y: number }, g: PillGeometry): { x: number; y: number };
  settle(fn: () => void): void;
  cancelSettle(): void;
}
export const LINUX_GROUP_SETTLE_MS: number;
export function createLinuxOverlayGroupSync(
  platform: string | undefined | null,
  opts?: { settleMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: any) => void },
): LinuxOverlayGroupSync | null;
export function wantsLinuxManagedGroupDrag(
  platform: string | undefined | null,
  backend: 'x11' | 'wayland' | null,
  env: { NATIVELY_OVERLAY_GROUP_DRAG?: string } | undefined | null,
): boolean;
export function overlayGroupDragSenderAllowed(
  platform: string | undefined | null,
  s: { senderId: number; pillId?: number | null; overlayId?: number | null; managed: boolean },
): boolean;
export const SHELL_DRAG_EXCLUDE: string;
export function startsShellDrag(target: { closest(sel: string): any; contains?(n: any): boolean } | null | undefined): boolean;
export function clampLinuxGroupOrigin(
  x: number,
  y: number,
  g: {
    workArea: { x: number; y: number; width: number; height: number };
    width: number;
    height: number;
    panelLeft: number | null;
    panelRight: number;
    topReserve: number;
  },
): { x: number; y: number };
