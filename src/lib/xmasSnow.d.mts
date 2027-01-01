export interface SnowTile {
    width: number;
    height: number;
    count: number;
    rMin: number;
    rMax: number;
    oMin: number;
    oMax: number;
    seed: number;
    soft?: boolean;
    shadow?: boolean;
}
export function snowTile(tile: SnowTile): string;
