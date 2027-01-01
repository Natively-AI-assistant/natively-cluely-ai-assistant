/**
 * AutoHeightReveal: a section that opens and closes under a switch, and keeps
 * following its content's height while it is open (Evin 2026-11-15, "better
 * animation" on Settings › Auto Answer's sub-rows).
 *
 * Why not framer's height: 'auto': it measures once, at the start. A child
 * that fills in later (the on-device model card waits for an IPC reply, then
 * gains its savings lines) made the open stop short and then snap. Here a
 * ResizeObserver feeds the measured height into the animation, so a late child
 * grows the section smoothly instead.
 *
 * Motion (transitions.dev tokens): height open 250ms / close 180ms on
 * --ease-smooth-out; the rows inside enter 6px up, 2px blur, staggered 40ms,
 * and on close just fade (100ms) before the height folds. Reduced motion: the
 * height changes at once and the rows only fade.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';

const EASE = [0.22, 1, 0.36, 1] as const;

export const AutoHeightReveal: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => {
    const reduce = useReducedMotion() ?? false;
    const inner = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState<number | null>(null);

    useLayoutEffect(() => {
        const el = inner.current;
        if (!el) return;
        setHeight(el.offsetHeight);
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    return (
        <motion.div
            className={`overflow-hidden ${className ?? ''}`}
            initial={{ height: 0 }}
            animate={{ height: height ?? 'auto' }}
            exit={{ height: 0, transition: reduce ? { duration: 0 } : { duration: 0.18, ease: EASE, delay: 0.06 } }}
            transition={reduce ? { duration: 0 } : { duration: 0.25, ease: EASE }}
        >
            <motion.div
                ref={inner}
                initial="hidden"
                animate="shown"
                exit="gone"
                variants={{ shown: { transition: { staggerChildren: reduce ? 0 : 0.04, delayChildren: reduce ? 0 : 0.04 } } }}
            >
                {children}
            </motion.div>
        </motion.div>
    );
};

/** One row inside an AutoHeightReveal: rises 6px out of a 2px blur, in the parent's stagger. */
export const RevealRow: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const reduce = useReducedMotion() ?? false;
    return (
        <motion.div
            variants={{
                hidden: reduce ? { opacity: 0 } : { opacity: 0, transform: 'translateY(6px)', filter: 'blur(2px)' },
                shown: reduce
                    ? { opacity: 1, transition: { duration: 0.15 } }
                    : { opacity: 1, transform: 'translateY(0px)', filter: 'blur(0px)', transition: { duration: 0.25, ease: EASE }, transitionEnd: { transform: 'none', filter: 'none' } },
                gone: { opacity: 0, transition: { duration: 0.1, ease: 'easeOut' } },
            }}
        >
            {children}
        </motion.div>
    );
};
