import { useEffect, useState } from 'react';

/** Whether this window has focus. While `enabled` is false it listens to nothing and says true. */
export function useWindowFocused(enabled: boolean): boolean {
    const [focused, setFocused] = useState(() => document.hasFocus());

    useEffect(() => {
        if (!enabled) return;
        const look = () => setFocused(document.hasFocus());
        look();
        window.addEventListener('focus', look);
        window.addEventListener('blur', look);
        return () => {
            window.removeEventListener('focus', look);
            window.removeEventListener('blur', look);
        };
    }, [enabled]);

    return !enabled || focused;
}
