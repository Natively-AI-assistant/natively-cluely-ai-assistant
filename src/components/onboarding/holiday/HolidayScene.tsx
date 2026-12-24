// The holiday sale card's picture: drawn artwork with a moving scene over it.
//
//   Christmas   Santa and two reindeer cross the moon with gold dust behind
//               them, the tree's lights twinkle, snow falls
//   New Year    fireworks over a lake, with their light on the water
//
// Drawn by scripts (no generated images). It moves only while `running`: the
// genie copies the card as it stands, so the picture holds its opening moment
// until the card has landed, and holds still again as it drains away. With
// reduced motion it is one still.
import React, { useLayoutEffect, useRef } from 'react';
import type { HolidaySale } from '../../../lib/holidaySale.mjs';
import xmasArt from '../../../assets/holiday/xmas.jpg';
import newYearBack from '../../../assets/holiday/newyear-back.jpg';
import newYearFront from '../../../assets/holiday/newyear-front.webp';
// Inlined, not an <img>: the reindeer's legs are animated by the CSS below.
import santa from '../../../assets/holiday/santa.svg?raw';
import {
  SCENE_W, SCENE_H, SCENE_MOMENTS, drawChristmas, drawFireworks, farTeam, nearTeam, type TeamAt,
} from './holidayScenes';
import './holiday.css';

/** The tree's lights, in the artwork's px, in three groups that twinkle out of step. */
const LIGHTS: { color: string; at: [number, number][] }[] = [
  { color: '#ffd877', at: [[125.1, 227.1], [142.4, 260.9], [104.5, 290.8], [147.2, 306.9], [152.3, 323.6], [159.7, 339.2], [166, 355.6], [143.8, 374.1], [144.3, 387.7]] },
  { color: '#ff7466', at: [[124.5, 244.1], [109.7, 276.4], [143.2, 293.5], [95.9, 325.1], [91.3, 339.1], [93.1, 355.9], [80, 369.6], [168, 370.2], [178.2, 387.3]] },
  { color: '#ffe7a6', at: [[109.9, 260.8], [142.8, 276.2], [100.9, 308.9], [124.4, 323.5], [124.7, 340.7], [123, 359.2], [112.3, 372.5], [73.5, 386.3], [175.4, 403]] },
];

const FILL: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' };

const place = (el: HTMLElement | null, at: TeamAt, flip: string) => {
  if (!el) return;
  el.style.transform = `translate(${at.x.toFixed(2)}px, ${at.y.toFixed(2)}px) ${flip || `rotate(${at.angle.toFixed(4)}rad)`}`;
  el.style.visibility = at.on ? '' : 'hidden';
};

export const HolidayScene: React.FC<{ sale: HolidaySale; running: boolean; reduced: boolean }> = ({ sale, running, reduced }) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nearRef = useRef<HTMLDivElement>(null);
  const farRef = useRef<HTMLDivElement>(null);
  // Seconds into the scene, kept when it pauses so it goes on from there.
  const clockRef = useRef<number | null>(null);

  // The scene is drawn 232 × 458, the panel's size on a full-size card. A
  // narrower window or longer text changes the panel, and the scene covers it.
  useLayoutEffect(() => {
    const frame = frameRef.current, scene = sceneRef.current;
    if (!frame || !scene) return;
    const fit = () => {
      const k = Math.max(frame.clientWidth / SCENE_W, frame.clientHeight / SCENE_H) || 1;
      scene.style.transform = `translate(-50%, -50%) scale(${k})`;
    };
    fit();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const x = canvas?.getContext('2d');
    if (!canvas || !x) return;
    // Two device pixels per px at most: past that the difference cannot be seen.
    const density = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    canvas.width = Math.round(SCENE_W * density);
    canvas.height = Math.round(SCENE_H * density);
    x.setTransform(density, 0, 0, density, 0, 0);

    const draw = (t: number) => {
      if (sale === 'newyear') { drawFireworks(x, t); return; }
      place(nearRef.current, nearTeam(t), '');
      place(farRef.current, farTeam(t), 'scale(-1, 1)');
      drawChristmas(x, t);
    };

    const moments = SCENE_MOMENTS[sale];
    if (reduced) { draw(moments.still); return; }
    const from = clockRef.current ?? moments.open;
    draw(from);
    if (!running) return;

    let raf = 0;
    let last: number | null = null;
    let t = from;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (last === null) { last = now; return; }
      // 60 frames a second is plenty; a 120 Hz screen would pay double for the same picture.
      if (now - last < 12) return;
      // A window that was hidden comes back where it left off, not minutes later.
      t += Math.min(0.1, (now - last) / 1000);
      last = now;
      clockRef.current = t;
      if (!document.hidden) draw(t);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [sale, running, reduced]);

  return (
    <div ref={frameRef} aria-hidden="true" className="hs-frame" data-still={reduced || !running ? '' : undefined}>
      <div ref={sceneRef} className="hs-scene" style={{ width: SCENE_W, height: SCENE_H }}>
        <img src={sale === 'christmas' ? xmasArt : newYearBack} alt="" draggable={false} style={FILL} />
        {sale === 'christmas' && (
          <>
            <div ref={farRef} className="hs-team hs-far" dangerouslySetInnerHTML={{ __html: santa }} />
            <div ref={nearRef} className="hs-team hs-near" dangerouslySetInnerHTML={{ __html: santa }} />
            {LIGHTS.map(({ color, at }, i) => (
              <svg key={color} viewBox={`0 0 ${SCENE_W} ${SCENE_H}`} className="hs-lights" fill={color} style={{ animationDelay: `${i * -1.7}s` }}>
                {at.map(([cx, cy]) => (
                  <g key={`${cx},${cy}`}>
                    <circle cx={cx} cy={cy} r="5.4" opacity=".2" />
                    <circle cx={cx} cy={cy} r="1.9" />
                  </g>
                ))}
              </svg>
            ))}
            <svg viewBox="0 0 80 80" width="80" height="80" style={{ position: 'absolute', left: 86, top: 133 }}>
              <defs>
                <radialGradient id="hs-star">
                  <stop offset="0" stopColor="#ffd98a" stopOpacity=".62" />
                  <stop offset="1" stopColor="#ffd98a" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="40" cy="40" r="40" fill="url(#hs-star)" />
              <path d="M40 29L42.7 36.3L50.5 36.6L44.4 41.4L46.5 48.9L40 44.6L33.5 48.9L35.6 41.4L29.5 36.6L37.3 36.3Z" fill="#ffdf8f" stroke="#fff3c9" strokeWidth=".7" strokeLinejoin="round" />
            </svg>
          </>
        )}
        <canvas ref={canvasRef} className="hs-canvas" />
        {sale === 'newyear' && <img src={newYearFront} alt="" draggable={false} style={FILL} />}
      </div>
    </div>
  );
};
