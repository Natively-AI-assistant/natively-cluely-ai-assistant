import React from 'react';
import { snowTile } from '../../lib/xmasSnow.mjs';
import './xmas.css';

type Place = 'hero' | 'card' | 'calendar';

/** Tile size, flakes on it, and how strong they are, for each place snow falls. */
const PLACES: Record<Place, { width: number; height: number; count: number; opacity: number; seed: number }> = {
    hero: { width: 1200, height: 324, count: 48, opacity: 0.62, seed: 7 },
    card: { width: 600, height: 198, count: 44, opacity: 0.85, seed: 41 },
    calendar: { width: 300, height: 198, count: 16, opacity: 0.7, seed: 77 },
};

/** Three depths: far flakes small, faint and slow, near ones larger, softer and quicker. */
const DEPTHS = [
    { share: 0.55, rMin: 0.5, rMax: 0.9, oMin: 0.3, oMax: 0.6, seconds: 34, sway: 8 },
    { share: 0.32, rMin: 0.9, rMax: 1.5, oMin: 0.45, oMax: 0.85, seconds: 23, sway: 9.7 },
    { share: 0.13, rMin: 2.2, rMax: 3, oMin: 0.45, oMax: 0.7, seconds: 16, sway: 11.4, soft: true },
];

interface Layer {
    sway: React.CSSProperties;
    fall: React.CSSProperties;
}

const cache = new Map<string, Layer[]>();

function layers(place: Place, light: boolean): Layer[] {
    const key = `${place}:${light}`;
    const kept = cache.get(key);
    if (kept) return kept;
    const { width, height, count, opacity, seed } = PLACES[place];
    // On the light theme's grey, white snow needs size and a soft shadow to be seen,
    // and a soft edge over that shadow reads as a ring, so there the flakes are solid.
    const size = light ? 1.45 : 1;
    const strength = light ? 2.2 : opacity;
    const made = DEPTHS.map((d, i): Layer => ({
        sway: { animationDuration: `${d.sway}s`, animationDelay: `${i * -2.7}s` },
        fall: {
            backgroundImage: `url("${snowTile({
                width, height, seed: seed + i, soft: d.soft && !light, shadow: light,
                count: Math.max(1, Math.round(count * d.share)),
                rMin: d.rMin * (d.soft && light ? 0.8 : size), rMax: d.rMax * (d.soft && light ? 0.8 : size),
                oMin: d.oMin * strength, oMax: d.oMax * strength,
            })}")`,
            '--xmas-tile': `${height}px`,
            // Same speed in px per second at every tile height.
            animationDuration: `${((d.seconds * height) / 310).toFixed(1)}s`,
        } as React.CSSProperties,
    }));
    cache.set(key, made);
    return made;
}

/** Falling snow behind the content of its nearest positioned parent. */
export const XmasSnow: React.FC<{ place: Place; light?: boolean }> = ({ place, light = false }) => (
    <div className="xmas-snow" aria-hidden="true">
        {layers(place, light).map(({ sway, fall }, i) => (
            <div key={i} className="xmas-move xmas-sway" style={sway}>
                <div className="xmas-move xmas-fall" style={fall} />
            </div>
        ))}
    </div>
);
