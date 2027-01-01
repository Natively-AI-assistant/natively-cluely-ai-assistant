import { useEffect, useState } from 'react';
import { getMeetingInterfaceTheme, resolveMeetingInterfaceTheme, type MeetingInterfaceTheme } from '../lib/meetingInterfaceTheme';
import { useResolvedTheme } from './useResolvedTheme';

const STYLES: MeetingInterfaceTheme[] = ['default', 'liquid-glass', 'modern', 'lavender'];

/**
 * The style a window of the meeting paints for the user's pick (Default is Lavender).
 *
 * The pick changes in Settings, in another window. `storage` fires in this one when its own
 * setMeetingInterfaceTheme() dispatches it; `interface-theme:changed` is relayed by main to
 * every window. Without the second the overlay held a stale style across hide and show, which
 * gave a half-painted interface at the next meeting.
 */
export function useInterfaceTheme(): MeetingInterfaceTheme {
  const [theme, setTheme] = useState<MeetingInterfaceTheme>(getMeetingInterfaceTheme);
  const appTheme = useResolvedTheme();
  useEffect(() => {
    const onStorage = () => setTheme(getMeetingInterfaceTheme());
    window.addEventListener('storage', onStorage);
    const off = window.electronAPI?.onMeetingInterfaceThemeChanged?.((next) => {
      if (STYLES.includes(next as MeetingInterfaceTheme)) setTheme(next as MeetingInterfaceTheme);
    });
    return () => {
      window.removeEventListener('storage', onStorage);
      off?.();
    };
  }, []);
  return resolveMeetingInterfaceTheme(theme, appTheme);
}
