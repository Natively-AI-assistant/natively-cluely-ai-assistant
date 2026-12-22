/**
 * The one place ProEntitlementReconciler meets the running app. Everything
 * platform- or Electron-shaped lives here so the reconciler itself stays pure.
 *
 * Nothing in this file branches on the operating system: credentials come from
 * CredentialsManager, the licence from LicenseManager, and the two network calls
 * are plain fetches. Behaviour is the same on macOS and Windows.
 */
import { BrowserWindow } from 'electron';
import { TRIAL_SENTINEL_KEY } from '../config/constants';
import { nativelyApiBase } from './nativelyApiBase';
import { nativelyIdentityHeaders } from './nativelyIdentity';
import { noteNoticesVersion } from './notices/noticeHooks';
import { observeKeyUsage } from './telemetry/accountEvents';
import { getAppConnectivityWatcher } from './connectivityWiring';
import type { FailureReason } from './connectivityWatcher';
import {
  createProEntitlementReconciler,
  type ActivateAnswer,
  type PlanAnswer,
  type ReconcilerStatus,
} from './ProEntitlementReconciler';

const API_BASE = nativelyApiBase();

type Reconciler = ReturnType<typeof createProEntitlementReconciler>;
let instance: Reconciler | null = null;
// Why the last Pro check was asked for, so a failure is reported as "after a key
// was saved" or "the Pro check". The reconciler's own retries do not change it.
let lastReason: FailureReason = 'pro_check';

/** The premium module is absent from open-source builds; absence means "nothing to do". */
function licenseManager(): any | null {
  try {
    const { LicenseManager } = require('../../premium/electron/services/LicenseManager');
    return LicenseManager.getInstance();
  } catch {
    return null;
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

async function fetchPlan(key: string): Promise<PlanAnswer> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/v1/usage`, {
      headers: { ...nativelyIdentityHeaders(), 'x-natively-key': key },
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    observeKeyUsage(key, 0);
    throw e;
  }
  // The server's verdict on this key, for key_entered (telemetry/accountEvents.ts).
  observeKeyUsage(key, res.status);
  noteNoticesVersion(res);
  if (res.status >= 200 && res.status < 300) {
    const data = (await res.json().catch(() => null)) as any;
    return typeof data?.plan === 'string' ? { ok: true, plan: data.plan } : { ok: false, status: res.status };
  }
  // 401/403 are the server refusing the key. 429 and 5xx say nothing about it.
  return { ok: false, status: res.status, keyRejected: res.status === 401 || res.status === 403 };
}

export function getProEntitlementReconciler(): Reconciler {
  if (instance) return instance;
  const reconciler = createProEntitlementReconciler({
    getApiKey: () => {
      try {
        const { CredentialsManager } = require('./CredentialsManager');
        return CredentialsManager.getInstance().getNativelyApiKey();
      } catch {
        return null;
      }
    },
    isTrialKey: (key) => key === TRIAL_SENTINEL_KEY,
    // No premium module → report "already fine" so the reconciler never runs.
    isPremium: () => { const lm = licenseManager(); return lm ? Boolean(lm.isPremium()) : true; },
    fetchPlan,
    activate: async (key): Promise<ActivateAnswer> => {
      const lm = licenseManager();
      if (!lm) return { success: false, skipped: true };
      // The Pro retry: a check the app makes by itself (key_check at 'periodic').
      return lm.activateWithApiKey(key, 'periodic');
    },
    // A Pro pack activated while its AI or speech-to-text is off Natively API
    // holds its licence but shows no Pro (packs/packProRule.ts).
    onActivated: () => {
      let isPremium = true;
      try { isPremium = (require('./proAccess') as typeof import('./proAccess')).isLicencePremium(); } catch { /* as activated */ }
      broadcast('license-status-changed', { isPremium });
    },
    onStatus: (status: ReconcilerStatus) => {
      broadcast('pro-activation-status', status);
      try { (require('./connectivityState') as typeof import('./connectivityState')).connectivityState().lastProError = status.lastError; } catch { /* best effort */ }
      // A failure that looks like the network: find out why (once per 30 minutes),
      // tell the person, report it, and undo a stale certificate store if that is it.
      if (status.state === 'retrying' || status.state === 'gave_up') {
        try {
          void getAppConnectivityWatcher().onFailure(lastReason, status.lastError).catch(() => { /* never into the status callback */ });
        } catch { /* best effort */ }
      }
    },
    schedule: (fn, ms) => {
      const t = setTimeout(() => { void fn(); }, ms);
      // A pending retry must never hold the app open on quit.
      if (typeof (t as any).unref === 'function') (t as any).unref();
      return () => clearTimeout(t);
    },
  });
  instance = {
    ...reconciler,
    run: (reason, hint) => {
      lastReason = reason === 'key-saved' ? 'key_saved' : 'pro_check';
      return reconciler.run(reason, hint);
    },
  };
  return instance;
}
