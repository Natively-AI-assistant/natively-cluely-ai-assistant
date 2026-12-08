import { useCallback, useEffect, useState } from 'react';
import type { PackProPausedBy } from '../lib/packProPause';

/**
 * A Pro pack whose Pro is paused, as the Profile Intelligence and Modes
 * paywalls need it (2026-12-08): read from license:get-details (packProPaused,
 * packProPausedBy), read again whenever the licence changes, and `resume()`
 * for their "Use Natively API" button (license:resume-pack-pro).
 *
 * `active`: the paywall is showing. Nothing is read otherwise.
 * `pause`: null when no pack is paused (no pack, or Pro is on).
 */
export type PackPauseState = 'idle' | 'busy' | 'failed';

export interface PackProPause {
  pause: { by: PackProPausedBy | null } | null;
  state: PackPauseState;
  /** Resolves true when Pro is on afterwards. */
  resume: () => Promise<boolean>;
}

export function usePackProPause(active: boolean): PackProPause {
  const [paused, setPaused] = useState(false);
  const [by, setBy] = useState<PackProPausedBy | null>(null);
  const [state, setState] = useState<PackPauseState>('idle');

  const read = useCallback(async () => {
    try {
      const d = await window.electronAPI?.licenseGetDetails?.();
      setPaused(Boolean(d?.packProPaused));
      setBy(d?.packProPausedBy ?? null);
    } catch { /* the plain paywall stays */ }
  }, []);

  useEffect(() => {
    if (!active) return;
    void read();
    const off = window.electronAPI?.onLicenseStatusChanged?.(() => { void read(); });
    return () => { try { off?.(); } catch { /* already gone */ } };
  }, [active, read]);

  const resume = useCallback(async () => {
    setState('busy');
    try {
      const r = await window.electronAPI?.licenseResumePackPro?.();
      if (r?.success) {
        setPaused(false);
        setState('idle');
        return true;
      }
      setState('failed');
      // The licence as it reads now: still paused (with its causes), or no
      // pack any more, which puts the plain paywall back.
      await read();
      return false;
    } catch {
      setState('failed');
      return false;
    }
  }, [read]);

  return { pause: paused ? { by } : null, state, resume };
}
