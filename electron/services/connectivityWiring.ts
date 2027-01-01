/**
 * The one place the connection check meets the running app (2026-11-18, #759):
 * real probes, the Electron proxy setting, the funnel report and the window
 * notice. The decisions are in connectivityDiagnosis.ts and connectivityWatcher.ts.
 *
 * No platform branches: the probes are Node's own, the proxy setting is
 * Electron's session.resolveProxy (system proxy on both OSes), and the
 * certificate undo is a Node call.
 */
import { BrowserWindow, session } from 'electron';
import { nativelyApiBase } from './nativelyApiBase';
import { diagnoseConnection } from './connectivityDiagnosis';
import { createRealProbes } from './connectivityProbes';
import { createConnectivityWatcher, settleRetry, type FailureReason } from './connectivityWatcher';
import { dropSystemCertificates, restoreSystemCertificates, getSystemCertificateStats } from '../utils/systemCertificates';
import { funnelTelemetry } from './FunnelTelemetry';
import { connectivityState } from './connectivityState';
import { wrapFetchForApiFailures } from './apiFailureHook';
import { keepApiConnection, OWN_KEY_ORIGINS } from './keptApiConnection';
import { describeProbeError } from '../rag/providers/probeError';

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

/** The most recent connection check, for the diagnostic report. */
export function getLastDiagnosis() {
  return connectivityState().lastDiagnosis;
}

/** The most recent finding shown to the person, for a Settings panel that opens after it was sent. */
export function getLastNotice() {
  return connectivityState().lastNotice;
}

export function createAppConnectivityWatcher(retry: () => Promise<string>) {
  return createConnectivityWatcher({
    diagnose: (reason: FailureReason) => diagnoseConnection(
      createRealProbes({
        resolveProxy: (url) => session.defaultSession.resolveProxy(url),
        certStats: getSystemCertificateStats,
        // With Usage statistics off the check still runs and the person still sees the result, but it
        // makes no request to anyone but Natively (PRIVACY.md): the control sites are not asked.
        ...(funnelTelemetry.isEnabled() ? {} : { controlUrls: [] }),
      }),
      new URL(nativelyApiBase()).hostname,
      { reason },
    ),
    track: (props) => {
      connectivityState().lastDiagnosis = { reason: String(props.reason), verdict: String(props.verdict), report: { ...props } };
      return funnelTelemetry.track('connect_diag', props);
    },
    notify: (notice) => {
      connectivityState().lastNotice = { ...notice, at: Date.now() };
      broadcast('connect-diagnosis', notice);
    },
    heal: () => dropSystemCertificates(),
    restore: () => { restoreSystemCertificates(); },
    retry,
    log: (message) => console.log(message),
  });
}

const retryAfterHeal = (): Promise<string> => settleRetry(
  () => {
    const { getProEntitlementReconciler } = require('./proEntitlementWiring') as typeof import('./proEntitlementWiring');
    return getProEntitlementReconciler().run('retry');
  },
  async () => { await fetch(`${nativelyApiBase()}/v1/plans`, { signal: AbortSignal.timeout(8000) }); return true; },
  () => connectivityState().lastProError,
);

/** One watcher for every trigger and every bundle, so they share one 30-minute throttle. */
export function getAppConnectivityWatcher(): ReturnType<typeof createAppConnectivityWatcher> {
  const state = connectivityState();
  return (state.watcher ??= createAppConnectivityWatcher(retryAfterHeal)) as ReturnType<typeof createAppConnectivityWatcher>;
}

/** A failed call to Natively, from anywhere in the main process. Never throws. */
export function reportApiFailure(reason: FailureReason, description: string | undefined): void {
  try { void getAppConnectivityWatcher().onFailure(reason, description).catch(() => { /* best effort */ }); } catch { /* best effort */ }
}

/**
 * Natively answered a call: what a check found before is over. One failed call
 * while the Wi-Fi came up left "This computer does not seem to be online" in
 * Settings for the rest of the run (2026-12-25).
 */
export function connectionWorks(): void {
  const state = connectivityState();
  const notice = state.lastNotice;
  if (!notice) return;
  state.lastNotice = undefined;
  if (!notice.healed && notice.verdict !== 'reachable') broadcast('connect-diagnosis', { verdict: 'reachable', message: '', healed: false });
}

/**
 * Start the connection check for any failed fetch to the Natively API, and keep
 * its connection, and those to the providers of the user's own keys, open between
 * two questions. Call once, after .env is loaded.
 */
export function installApiFailureHook(): void {
  try {
    if (typeof globalThis.fetch !== 'function') return;
    const apiOrigin = new URL(nativelyApiBase()).origin;
    globalThis.fetch = wrapFetchForApiFailures(keepApiConnection(globalThis.fetch, { apiOrigin, ownKeyOrigins: OWN_KEY_ORIGINS }), {
      apiOrigin,
      onFailure: reportApiFailure,
      onAnswer: connectionWorks,
      describe: describeProbeError,
    });
  } catch { /* the app works without it */ }
}
