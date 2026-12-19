export function wantsLinuxFrameExtents(platform: string | undefined | null, backend: 'x11' | 'wayland' | null): boolean;
export function overlayFrameExtents(g: {
  width: number;
  panelLeft: number | null;
  panelRight: number;
  inset: number;
  scale: number;
}): [number, number, number, number];
export function sameExtents(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): boolean;
