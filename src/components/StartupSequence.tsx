import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsPresent } from 'framer-motion';
import appIcon from './icon.png';
import { prepareSplash, renderSplash, type SplashScene } from './startup/splashRenderer';
import {
    INTRO_BUSY_CAP_MS, INTRO_CALM_MS, INTRO_CAP_MS, LIFT, LOGO_OUT, LOGO_READY, SPLASH_DISMISS_MS, SPLASH_HARD_CAP_MS, SPLASH_SETTLE_MS, introStart,
} from './startup/splashTimeline';
import { whenDrawn } from '../lib/whenDrawn';

interface StartupSequenceProps {
    onComplete: () => void;
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// The canvas is backed at the display's scale, up to 2x and up to this many
// pixels: a maximised launcher on a 5K display would otherwise ask for a 50 MP
// canvas to draw a few thousand small characters.
const MAX_CANVAS_PIXELS = 8_000_000;

// Drawn unseen before the intro starts, by turns: the field, and the logo pulling into focus.
const PREPARE_FRAMES_MS = [700, 1300];

const StartupSequence: React.FC<StartupSequenceProps> = ({ onComplete }) => {
    // Keep the latest onComplete in a ref so the timer effect can depend on []
    // and arm EXACTLY ONCE for the splash's lifetime. If the effect depended on
    // `onComplete` directly, an un-memoized caller (a new closure per parent
    // re-render) would tear down and re-arm both timers on every render — and
    // the boot path re-renders many times — so the 5s hard-cap safety net could
    // keep resetting and never fire, trapping the user at the black splash. The
    // ref makes the safety net immune to prop-identity churn regardless of how
    // the caller passes onComplete.
    const onCompleteRef = React.useRef(onComplete);
    onCompleteRef.current = onComplete;

    const canvasRef = useRef<HTMLCanvasElement>(null);
    // When the intro's clock started; null while its frames are only being prepared.
    const startedAtRef = useRef<number | null>(null);

    // The intro, once it can be drawn smoothly (lib/whenDrawn.ts).
    useEffect(() => {
        const mountedAt = performance.now(), reduced = prefersReducedMotion();
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Primary dismiss: the moment nothing on the splash moves any more. The launcher is
        // mounted behind it from here, and the exit uncovers it. These are timers on purpose —
        // Chromium stops requestAnimationFrame for a covered window, and the
        // splash must still hand over to the launcher there.
        const begin = () => {
            startedAtRef.current = introStart(mountedAt, performance.now());
            timer = setTimeout(() => {
                const logo = boxRef.current?.firstElementChild as HTMLElement | null | undefined;
                if (logo && !reduced) Object.assign(logo.style, { transform: `scale(${LOGO_READY.scale})`, opacity: `${LOGO_READY.opacity}` });
                onCompleteRef.current();
            }, startedAtRef.current + SPLASH_DISMISS_MS - performance.now());
        };
        const cancel = reduced || !canvasRef.current ? (begin(), undefined) : whenDrawn(begin, INTRO_CAP_MS, { busyCapMs: INTRO_BUSY_CAP_MS, calmMs: INTRO_CALM_MS });
        // Hard-cap safety net: no matter what, the splash must never persist past
        // 5s. If the primary timer's onComplete is ever prevented from advancing
        // the app (e.g. a throw upstream, a dropped state update), this guarantees
        // the launcher is revealed rather than leaving the user staring at the
        // black logo — the "stuck at logo" failure mode. Idempotent: onComplete
        // just flips showStartup=false, so a double-call is harmless.
        const hardCap = setTimeout(() => {
            try { onCompleteRef.current(); } catch { /* never let the splash trap the user */ }
        }, SPLASH_HARD_CAP_MS);
        return () => {
            cancel?.();
            clearTimeout(timer);
            clearTimeout(hardCap);
        };
        // Mount-once: arm the dismissal timers a single time. onComplete is read
        // through onCompleteRef so it is intentionally NOT a dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // If the canvas cannot be set up, the splash is the plain logo: it must
    // never be the reason the app shows a blank window.
    const [plain, setPlain] = useState(false);
    // The exit starts when AnimatePresence starts removing the splash, not at
    // the dismiss time: App can hold the splash past it (the welcome gate). App
    // keeps the splash mounted until the exit has ended and removes it; nothing
    // here can delay that.
    const isPresent = useIsPresent();
    const boxRef = useRef<HTMLDivElement>(null);
    const leaving = useRef(false);
    useEffect(() => {
        if (isPresent || leaving.current) return;
        leaving.current = true;
        // the logo is whatever the box holds: the canvas, or the plain image
        const box = boxRef.current, logo = box?.firstElementChild;
        if (!box) return;
        if (!logo || prefersReducedMotion()) {
            // no movement: the still frame dissolves
            box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: 'ease-out', fill: 'forwards' });
            return;
        }
        // The logo falls back into the black, then the black lifts off the
        // launcher underneath. The canvas is a finished frame by now, so this is
        // transform and opacity only: it runs on the compositor and stays smooth
        // while the launcher mounts on the main thread.
        logo.animate([{ transform: `scale(${LOGO_READY.scale})` }, { transform: `scale(${LOGO_OUT.scale})` }], { duration: LOGO_OUT.moveMs, easing: LOGO_OUT.moveEase, fill: 'forwards' });
        logo.animate([{ opacity: LOGO_READY.opacity }, { opacity: 0 }], { duration: LOGO_OUT.fadeMs, easing: LOGO_OUT.fadeEase, fill: 'forwards' });
        box.animate([{ opacity: 1 }, { opacity: 0 }], { delay: LIFT.at, duration: LIFT.ms, easing: LIFT.ease, fill: 'forwards' });
    }, [isPresent]);

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) {
            setPlain(true);
            return;
        }
        const reduced = prefersReducedMotion();
        let scene: SplashScene | null = null;
        let raf = 0, prepared = 0, unseen = false;

        const draw = () => {
            raf = 0;
            if (!scene) return;
            const startedAt = startedAtRef.current;
            if (!reduced && startedAt === null) {
                // a quarter of one step out of 255: drawn, and not to be seen on the black
                unseen = true;
                canvas.style.opacity = '0.001';
                renderSplash(ctx, scene, PREPARE_FRAMES_MS[prepared++ % PREPARE_FRAMES_MS.length]);
                raf = requestAnimationFrame(draw);
                return;
            }
            if (unseen) {
                unseen = false;
                canvas.style.opacity = '';
            }
            // reduced motion: the settled frame, once
            const t = reduced ? SPLASH_SETTLE_MS : performance.now() - (startedAt ?? 0);
            renderSplash(ctx, scene, t);
            // from the settle on the frame no longer changes, so stop asking for frames
            if (t < SPLASH_SETTLE_MS) raf = requestAnimationFrame(draw);
        };
        const layout = () => {
            // The layout size, not getBoundingClientRect: a transform on an
            // ancestor must never resize the backing store.
            const width = canvas.clientWidth, height = canvas.clientHeight;
            if (width < 1 || height < 1) return;
            const scale = Math.max(1, Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_CANVAS_PIXELS / (width * height))));
            const W = Math.round(width * scale), H = Math.round(height * scale);
            if (scene && canvas.width === W && canvas.height === H) return;
            try {
                canvas.width = W;
                canvas.height = H;
                scene = prepareSplash(W, H, scale);
            } catch (err) {
                console.warn('[StartupSequence] character splash unavailable, showing the plain logo', err);
                scene = null;
                setPlain(true);
                return;
            }
            if (raf) cancelAnimationFrame(raf);
            draw();
        };

        layout();
        // Reduced motion gets the settled frame with no movement, but not a hard
        // cut: App no longer fades the splash in, so the still frame fades in here.
        if (reduced) canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: 'ease-out' });
        const resize = new ResizeObserver(layout);
        resize.observe(canvas);
        return () => {
            resize.disconnect();
            if (raf) cancelAnimationFrame(raf);
        };
    }, []);

    return (
        <div ref={boxRef} className="fixed inset-0 z-[100] bg-[#000000] flex items-center justify-center overflow-hidden">
            {plain ? (
                <img src={appIcon} alt="Natively" className="w-24 h-24 object-contain" />
            ) : (
                <canvas ref={canvasRef} role="img" aria-label="Natively" className="absolute inset-0 w-full h-full block" />
            )}
        </div>
    );
};

export default StartupSequence;
