import { useEffect, useState } from 'react';
import { watchWindowAway } from '../lib/windowAway';

/** Whether this window has been hidden or minimized for a while. While `enabled` is false it listens to nothing and says false. */
export function useWindowAway(enabled: boolean): boolean {
    const [away, setAway] = useState(false);

    useEffect(() => (enabled ? watchWindowAway(document, setAway) : undefined), [enabled]);

    return enabled && away;
}
