import { useCallback, useEffect, useRef } from 'react';

const covers = new Set<string>();

const mark = (name: string, covered: boolean) => {
    if (covered) covers.add(name); else covers.delete(name);
    // On the element itself: a state would draw the whole launcher anew as the card lands.
    const launcher = document.getElementById('launcher-container');
    if (covers.size > 0) launcher?.setAttribute('data-covered', '');
    else launcher?.removeAttribute('data-covered');
};

/**
 * Marks the launcher as covered (data-covered) while the panel `name` lies over it, so
 * what moves behind it stands still (xmas.css). Give the returned function to the
 * panel's onOpened: from its landing until it starts to go. `seeThrough`: the panel is
 * open but lets the launcher show.
 */
export function useLauncherCover(name: string, open: boolean, seeThrough = false): () => void {
    const landed = useRef(false);
    const shownRef = useRef(false);
    shownRef.current = open && !seeThrough;

    useEffect(() => {
        if (!open) landed.current = false;
        mark(name, open && !seeThrough && landed.current);
    }, [name, open, seeThrough]);
    useEffect(() => () => mark(name, false), [name]);

    return useCallback(() => {
        landed.current = true;
        mark(name, shownRef.current);
    }, [name]);
}
