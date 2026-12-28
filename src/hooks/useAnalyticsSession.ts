import { useEffect } from 'react';
import { analytics } from '../lib/analytics/analytics.service';

/**
 * Starts analytics in one of the two large windows and says when it opened and closed.
 * The launcher is the app, the overlay is the assistant; no other window counts anything.
 *
 * Undetectable mode first (audit 2026-12-02): every window reads it before gtag.js is
 * loaded, and follows later switches, so no window talks to Google while the app is
 * undetectable. Only the launcher used to set it, after analytics had already started
 * everywhere.
 */
export function useAnalyticsSession(window_: 'launcher' | 'overlay'): void {
  useEffect(() => {
    let cancelled = false;
    void analytics.startAnalytics(window.electronAPI?.getUndetectable, window.electronAPI?.getUsageStatistics).then((running) => {
      if (cancelled || !running) return;
      if (window_ === 'overlay') analytics.trackAssistantStart();
      else analytics.trackAppOpen();
    });
    const removeUndetectableListener = window.electronAPI?.onUndetectableChanged?.((undetectable) => {
      analytics.setUndetectable(undetectable);
      if (!undetectable) analytics.initAnalytics();
    });
    const removeStatisticsListener = window.electronAPI?.onUsageStatisticsChanged?.((on) => analytics.setStatisticsOff(!on));
    const handleUnload = () => {
      if (window_ === 'overlay') analytics.trackAssistantStop();
      else analytics.trackAppClose();
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      cancelled = true;
      removeUndetectableListener?.();
      removeStatisticsListener?.();
      window.removeEventListener('beforeunload', handleUnload);
    };
  }, [window_]);
}
