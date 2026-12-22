export type Rgba = { r: number; g: number; b: number; a: number };
export function parseColor(c: string): Rgba | null;
export function luminance(c: Rgba): number;
export function over(fg: Rgba, bg: Rgba): Rgba;
export function contrast(x: Rgba, y: Rgba): number;
