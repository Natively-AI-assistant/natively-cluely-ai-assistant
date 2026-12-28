import React, { useEffect, useState } from 'react';
import { motion, useIsPresent, usePresence, type HTMLMotionProps, type TargetAndTransition } from 'framer-motion';
import { whenDrawn } from '../lib/whenDrawn';

// The layer a meeting's page opens in. Its variants are the launcher's; this
// only decides when the page itself starts to move.
//
// The first page after a start has some 37 small programs to build (277 ms on a
// Windows laptop, 2026-12-28), and nothing moves while one is built: the page
// came in with a stop of 125 to 180 ms. So the first time the grey surface
// lands over the list at once, as always, the page is drawn on it too faint to
// see, and then it moves in. Every later page moves in with the surface.

/** The surface has landed (the launcher's veil, 160 ms) and covers the list. */
export const VEIL_LANDED_MS = 170;
/** Never keep the page waiting longer than this. */
export const PAGE_DRAW_CAP_MS = 800;

let drawnOnce = false;

/** `covered`: only the surface shows. `drawing`: the page is drawn on it, unseen. `arrived`: it moves in. */
type Stage = 'covered' | 'drawing' | 'arrived' | 'shown';

export function MeetingPagePanel({ still, children, ...rest }: HTMLMotionProps<'div'> & { still: boolean }) {
    const [stage, setStage] = useState<Stage>(() => (drawnOnce || still ? 'shown' : 'covered'));
    const here = useIsPresent();
    useEffect(() => {
        if (!here) return; // closed again already
        if (stage === 'covered') {
            const landed = setTimeout(() => setStage('drawing'), VEIL_LANDED_MS);
            return () => clearTimeout(landed);
        }
        if (stage === 'drawing') return whenDrawn(() => { drawnOnce = true; setStage('arrived'); }, PAGE_DRAW_CAP_MS);
    }, [stage, here]);
    // Hidden, not just at opacity 0: that is prepared for the screen all the
    // same. The surface is `visible` on its own account.
    return (
        <motion.div {...rest} style={stage === 'covered' ? { visibility: 'hidden' } : undefined} initial="hidden" animate={stage} exit="gone">
            {children}
        </motion.div>
    );
}

interface ListProps extends HTMLMotionProps<'div'> {
    still: boolean;
    /** Where it goes as a page covers it, and comes back from. */
    recede: TargetAndTransition;
    settle: TargetAndTransition;
}

/**
 * The list the page covers. It grows a little as it goes, and that draws it
 * anew, at its larger size and in a layer of its own: another 190 ms of
 * programs, right as the surface came down. So before the first page it goes
 * once the surface has landed, and is drawn behind it along with the page. The
 * way back then has everything it needs.
 */
export function MeetingListPanel({ still, recede, settle, children, ...rest }: ListProps) {
    const [first] = useState(() => !drawnOnce && !still);
    const [here, remove] = usePresence();
    const [covered, setCovered] = useState(false);
    useEffect(() => {
        if (here) { setCovered(false); return; }
        if (!first) { remove(); return; } // its own exit, below, holds it for as long as it needs
        const landed = setTimeout(() => setCovered(true), VEIL_LANDED_MS);
        return () => clearTimeout(landed);
    }, [here, first, remove]);
    return (
        <motion.div
            {...rest}
            initial={recede}
            animate={covered ? recede : settle}
            exit={first ? undefined : recede}
            onAnimationComplete={() => { if (covered && !here) remove?.(); }}
        >
            {children}
        </motion.div>
    );
}
