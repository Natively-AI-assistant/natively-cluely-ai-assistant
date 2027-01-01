// The desktop telemetry relay, Electron half (2026-12-15). The queue and its
// rules are in desktopRelayCore.mjs (pure, tested); this file only wires them
// to the app: where to send, which install, whether Usage statistics is on.
//
// ON in packaged builds (or when NATIVELY_TELEMETRY_ENDPOINT points a dev build
// at a server of its own), and only while Usage statistics is on. A dev or
// agent launch never reports to production, as with the funnel.
//
// No platform branches: the platform is reported as process.platform says,
// paths come from Electron, and fetch is Electron's own.

import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildKind } from './buildInfo';
import { catalogueEntry } from './catalogueCore.mjs';
import { createDesktopRelay, mainErrorProps } from './desktopRelayCore.mjs';
import eventCatalogue from './eventCatalogue.json';
import { createDailyBudget, createJsonFile } from './relayFiles.mjs';
import { nativelyApiBase } from '../nativelyApiBase';
import { nativelyIdentityHeaders } from '../nativelyIdentity';
import { SettingsManager } from '../SettingsManager';
import { getAppSessionId } from '../UsageOutbox';

type Relay = ReturnType<typeof createDesktopRelay>;
let relay: Relay | null = null;

/** What is queued and not sent: written every minute of a meeting, at quit and on a crash. */
function outboxFile(): string {
  return path.join(app.getPath('userData'), 'telemetry_outbox.json');
}
/** How many of today's routine events this install has used. */
function budgetFile(): string {
  return path.join(app.getPath('userData'), 'telemetry_budget.json');
}

export function desktopRelayEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.NATIVELY_TELEMETRY_ENDPOINT || (app?.isPackaged === true);
}

/** This launch's id as every event we send carries it. */
export function launchId(): string {
  return getAppSessionId();
}

function usageStatisticsOn(): boolean {
  try { return SettingsManager.getInstance().get('telemetryEnabled') !== false; } catch { return true; }
}

/** Create the relay once and hand TelemetryService its sink. Never throws. */
export function startDesktopRelay(): Relay | null {
  try {
    if (relay || !desktopRelayEnabled()) return relay;
    const endpoint = process.env.NATIVELY_TELEMETRY_ENDPOINT || `${nativelyApiBase()}/v1/telemetry/desktop`;
    const outbox = createJsonFile({ file: outboxFile(), fs });
    const { telemetryService } = require('./TelemetryService');
    relay = createDesktopRelay({
      endpoint,
      appVersion: app.getVersion(),
      platform: process.platform,
      // The launch id the funnel sends too, so both land on one timeline.
      envelope: { app_session_id: getAppSessionId(), os_version: os.release(), arch: process.arch, build: buildKind() },
      isEnabled: usageStatisticsOn,
      isRoutine: (name: string) => catalogueEntry(name, eventCatalogue)?.routine === true,
      budget: createDailyBudget({ file: budgetFile(), fs }),
      store: outbox,
      reportDropped: (properties: Record<string, unknown>) => telemetryService.track({ name: 'diagnostics_dropped', properties }),
      fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
      // Which device and Pro licence: not for an endpoint that is not our API.
      headers: () => nativelyIdentityHeaders(endpoint),
      getInstallId: () => {
        try { return require('../InstallPingManager').getOrCreateInstallId() || undefined; } catch { return undefined; }
      },
      // The meeting id is set whatever the switch said when the meeting began;
      // the funnel ignores a meeting that began with the switch off.
      shouldPause: () => {
        if (telemetryService.meetingRunning()) return true;
        try { return require('../FunnelTelemetry').funnelTelemetry.meetingRunning(); } catch { return false; }
      },
      // The funnel's signed install token (registering first if needed).
      getToken: (installId: string) => require('../FunnelTelemetry').funnelTelemetry.installToken(installId),
      invalidateToken: (installId: string) => require('../FunnelTelemetry').funnelTelemetry.invalidateInstallToken(installId),
    });
    telemetryService.setRelay((record: unknown) => relay?.enqueue(record));
    // What an earlier launch saved goes first, under that launch.
    const saved = outbox.load();
    if (saved) relay.restore(saved);
    return relay;
  } catch (err) {
    console.warn('[Telemetry] desktop relay not started:', (err as Error)?.message);
    return null;
  }
}

/**
 * Save what is still queued, synchronously, for the next launch: a quit does
 * not wait for a network send, and a crash exits before one could finish.
 */
export function saveDesktopRelaySync(): void {
  try { relay?.saveSync(); } catch { /* best effort: never from a crash or quit path */ }
}

/**
 * At quit: no more sends (the relay's timer could fire after the save, and
 * that batch would go again from the saved copy), then save what is left.
 */
export function stopAndSaveDesktopRelaySync(): void {
  try { relay?.stop(); } catch { /* best effort */ }
  saveDesktopRelaySync();
}

/**
 * Usage statistics went off: what was waiting is forgotten and the outbox file
 * removed, also in a run whose relay never started. The budget file stays (a
 * day and a count): turning the switch off and on again does not reset the
 * day's allowance of routine events.
 */
export function clearDesktopRelay(): void {
  try {
    if (relay) { relay.clear(); return; }
    createJsonFile({ file: outboxFile(), fs }).clear();
  } catch { /* best effort */ }
}

export function reportMainError(kind: 'uncaught_exception' | 'unhandled_rejection', err: unknown): void {
  try {
    const { telemetryService } = require('./TelemetryService');
    telemetryService.track({ name: 'main_error', status: 'error', properties: mainErrorProps(kind, err) });
    if (kind === 'uncaught_exception') saveDesktopRelaySync();
  } catch { /* never from a crash handler */ }
}
