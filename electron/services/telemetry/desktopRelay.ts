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
import path from 'node:path';
import { createDesktopRelay, mainErrorProps } from './desktopRelayCore.mjs';
import { nativelyApiBase } from '../nativelyApiBase';
import { SettingsManager } from '../SettingsManager';

type Relay = ReturnType<typeof createDesktopRelay>;
let relay: Relay | null = null;

export function desktopRelayEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.NATIVELY_TELEMETRY_ENDPOINT || (app?.isPackaged === true);
}

function usageStatisticsOn(): boolean {
  try { return SettingsManager.getInstance().get('telemetryEnabled') !== false; } catch { return true; }
}

/** Create the relay once and hand TelemetryService its sink. Never throws. */
export function startDesktopRelay(): Relay | null {
  try {
    if (relay || !desktopRelayEnabled()) return relay;
    const endpoint = process.env.NATIVELY_TELEMETRY_ENDPOINT || `${nativelyApiBase()}/v1/telemetry/desktop`;
    relay = createDesktopRelay({
      endpoint,
      appVersion: app.getVersion(),
      platform: process.platform,
      isEnabled: usageStatisticsOn,
      fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
      getInstallId: () => {
        try { return require('../InstallPingManager').getOrCreateInstallId() || undefined; } catch { return undefined; }
      },
      shouldPause: () => { try { return require('../FunnelTelemetry').funnelTelemetry.meetingRunning(); } catch { return false; } },
      // The funnel's signed install token (registering first if needed).
      getToken: (installId: string) => require('../FunnelTelemetry').funnelTelemetry.installToken(installId),
      invalidateToken: (installId: string) => require('../FunnelTelemetry').funnelTelemetry.invalidateInstallToken(installId),
    });
    const { telemetryService } = require('./TelemetryService');
    telemetryService.setRelay((record: unknown) => relay?.enqueue(record));
    // What an earlier run saved at quit or crash goes first.
    try {
      const file = outboxFile();
      if (fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.rmSync(file, { force: true });
        relay.restore(Array.isArray(saved?.events) ? saved.events : []);
      }
    } catch { /* a damaged file is dropped */ try { fs.rmSync(outboxFile(), { force: true }); } catch { /* ignore */ } }
    return relay;
  } catch (err) {
    console.warn('[Telemetry] desktop relay not started:', (err as Error)?.message);
    return null;
  }
}

function outboxFile(): string {
  return path.join(app.getPath('userData'), 'telemetry_outbox.json');
}

/**
 * Save what is still queued, synchronously, for the next launch: a quit does
 * not wait for a network send, and a crash exits before one could finish.
 * The file is in the app's own userData folder (app.getPath, both platforms).
 */
export function saveDesktopRelaySync(): void {
  try {
    if (!relay) return;
    const events = relay.snapshot();
    // Nothing left: no saved copy either (an older one would be sent again).
    if (!events.length) { fs.rmSync(outboxFile(), { force: true }); return; }
    fs.writeFileSync(outboxFile(), JSON.stringify({ v: 1, events }), 'utf8');
  } catch { /* best effort: never from a crash or quit path */ }
}

/**
 * At quit: no more sends (the relay's timer could fire after the save, and
 * that batch would go again from the saved copy), then save what is left.
 */
export function stopAndSaveDesktopRelaySync(): void {
  try { relay?.stop(); } catch { /* best effort */ }
  saveDesktopRelaySync();
}

export function reportMainError(kind: 'uncaught_exception' | 'unhandled_rejection', err: unknown): void {
  try {
    const { telemetryService } = require('./TelemetryService');
    telemetryService.track({ name: 'main_error', status: 'error', properties: mainErrorProps(kind, err) });
    if (kind === 'uncaught_exception') saveDesktopRelaySync();
  } catch { /* never from a crash handler */ }
}
