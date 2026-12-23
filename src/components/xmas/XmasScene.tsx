import React from 'react';
import treeline from '../../UI_comp/xmas/treeline.svg';
import treesLeft from '../../UI_comp/xmas/trees-left.svg';
import treesRight from '../../UI_comp/xmas/trees-right.svg';
import bells from '../../UI_comp/xmas/bells.svg';
import { XmasSnow } from './XmasSnow';
import './xmas.css';

/**
 * The lit tree's lights, in the px of trees-left.svg, in three groups that
 * twinkle out of step. Each group is one layer whose opacity moves, so the
 * browser never repaints the tree.
 */
const LIGHTS: { color: string; at: [number, number][] }[] = [
    { color: '#ffd877', at: [[86.6, 87.3], [95.3, 110.6], [78.4, 136.8], [79.1, 149.3], [89.8, 161.6], [78.5, 174.1], [91.2, 186.4]] },
    { color: '#ff7466', at: [[81.1, 99.7], [70.6, 123.1], [99.7, 135.4], [94.9, 148.7], [106.2, 159.6], [96.2, 173.5], [111.4, 184.4]] },
    { color: '#ffe7a6', at: [[80, 112], [89.5, 124.3], [63.2, 147.3], [73.4, 161.1], [60.7, 172.1], [71, 185.9]] },
];

/**
 * The feature card's Christmas artwork: a clearing between firs at night, one lit
 * tree at the left edge, bells at the right, the middle dark for the words. The
 * files are drawn by a script; there are no generated images.
 */
export const XmasScene: React.FC = () => (
    <div className="xmas-scene" aria-hidden="true">
        <img src={treeline} alt="" className="xmas-treeline" />
        <img src={treesRight} alt="" className="xmas-trees-right" />
        <div className="xmas-trees-left">
            <img src={treesLeft} alt="" />
            {LIGHTS.map(({ color, at }, i) => (
                <svg key={color} viewBox="0 0 172 198" className="xmas-move xmas-lights" style={{ animationDelay: `${i * -1.7}s` }}>
                    {at.map(([x, y]) => (
                        <g key={`${x},${y}`} fill={color}>
                            <circle cx={x} cy={y} r="4" opacity=".2" />
                            <circle cx={x} cy={y} r="1.5" />
                        </g>
                    ))}
                </svg>
            ))}
        </div>
        <XmasSnow place="card" />
        <img src={bells} alt="" className="xmas-move xmas-bells" />
    </div>
);
