import { useCallback, useEffect, useState } from 'react';
import { readXmasPref, writeXmasPref, xmasSeasonOn } from '../lib/xmasTheme.mjs';

/**
 * The launcher's Christmas theme. `on` is the season and this computer's choice
 * together. Looked at again when the window gets focus, so an app left open past
 * 6 January drops the theme by itself, and on `storage`, which the Settings
 * switch sends within the same window.
 */
export function useXmasTheme(): { inSeason: boolean; on: boolean; setOn: (on: boolean) => void } {
    const [inSeason, setInSeason] = useState(() => xmasSeasonOn(new Date()));
    const [wanted, setWanted] = useState(() => readXmasPref(window.localStorage));

    useEffect(() => {
        const look = () => {
            setInSeason(xmasSeasonOn(new Date()));
            setWanted(readXmasPref(window.localStorage));
        };
        window.addEventListener('focus', look);
        window.addEventListener('storage', look);
        return () => {
            window.removeEventListener('focus', look);
            window.removeEventListener('storage', look);
        };
    }, []);

    const setOn = useCallback((on: boolean) => {
        writeXmasPref(window.localStorage, on);
        window.dispatchEvent(new Event('storage'));
    }, []);

    return { inSeason, on: inSeason && wanted, setOn };
}
