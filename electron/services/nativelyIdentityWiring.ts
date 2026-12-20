// Who this install is, for the Natively API: wires nativelyIdentityCore.mjs to
// the app (the hardware id, the stored Pro licence, the one Gumroad identify),
// and evidencePresenceCore.mjs (a licence activation, and a daily check-in while
// a licence or API key is saved in the app, kept as purchase evidence).
//
// No platform branches: the native module reads the hardware id on each
// platform, paths come from Electron. The check-ins' user agent names the
// platform as a value in a string, the same code on macOS and Windows.

import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativelyApiBase } from './nativelyApiBase';
import { createEvidencePresence } from './evidencePresenceCore.mjs';
import { createGumroadIdentifier, createNativelyIdentity } from './nativelyIdentityCore.mjs';
import { getNativelyIdentitySource, nativelyIdentityHeaders, setNativelyIdentitySource } from './nativelyIdentity';
import { createJsonFile } from './telemetry/relayFiles.mjs';

/**
 * Both reads block for some milliseconds (macOS starts a process for the
 * hardware id, and the licence is decrypted), so they wait until the windows
 * are on their way. A request before that goes without the headers.
 */
const READ_AFTER_MS = 1500;
/** The first daily check-in, after the read; then one look an hour (it sends at most once a UTC day). */
const DAILY_FIRST_AFTER_MS = 60_000;
const DAILY_EVERY_MS = 60 * 60_000;

/** The premium folder is absent from open-source builds. */
function licenseManager(): any | null {
  try {
    return require('../../premium/electron/services/LicenseManager').LicenseManager.getInstance();
  } catch { return null; }
}

function readHardwareId(): string | undefined {
  const manager = licenseManager();
  if (manager) return manager.getHardwareId();
  return require('../audio/nativeModuleLoader').loadNativeModule()?.getHardwareId?.();
}

function gumroadIdentifier() {
  const funnel = () => require('./FunnelTelemetry').funnelTelemetry;
  return createGumroadIdentifier({
    endpoint: `${nativelyApiBase()}/v1/licence/identify`,
    fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
    headers: () => nativelyIdentityHeaders(),
    // As with the funnel and the relay, a dev or agent launch does not write to
    // production; one pointed at its own server may.
    isEnabled: () => app.isPackaged === true || !!process.env.NATIVELY_API_URL,
    // Both, as the relay does: the funnel ignores a meeting that began with
    // Usage statistics off.
    meetingRunning: () => require('./telemetry/TelemetryService').telemetryService.meetingRunning() || funnel().meetingRunning(),
    getInstallId: () => require('./InstallPingManager').getOrCreateInstallId() || undefined,
    getToken: (installId: string) => funnel().installToken(installId),
    invalidateToken: (installId: string) => funnel().invalidateInstallToken(installId),
    store: createJsonFile({ file: path.join(app.getPath('userData'), 'licence-identified.json'), fs }),
    log: (line: string) => console.log(line),
  });
}

/** The API key in use, or undefined; never throws (a build or a test without credentials). */
function nativelyApiKey(): string | undefined {
  try {
    return require('./CredentialsManager').CredentialsManager.getInstance().getNativelyApiKey() || undefined;
  } catch { return undefined; }
}

function evidencePresence() {
  return createEvidencePresence({
    endpoint: `${nativelyApiBase()}/v1/evidence/presence`,
    fetchImpl: (...args: Parameters<typeof fetch>) => fetch(...args),
    headers: () => nativelyIdentityHeaders(),
    installId: () => require('./InstallPingManager').getOrCreateInstallId() || undefined,
    apiKey: nativelyApiKey,
    store: createJsonFile({ file: path.join(app.getPath('userData'), 'evidence-presence.json'), fs }),
    // The Gumroad identifier's switch: a dev or agent launch does not write to
    // production. Not Usage statistics: purchase evidence goes either way.
    isEnabled: () => app.isPackaged === true || !!process.env.NATIVELY_API_URL,
    log: (line: string) => console.log(line),
    userAgent: `Natively/${app.getVersion()} (${process.platform}; ${os.release()}; ${process.arch})`,
  });
}

/** Once per launch, whether Usage statistics is on or off. Reads nothing before `readAfterMs`. */
export function startNativelyIdentity(readAfterMs: number = READ_AFTER_MS): void {
  if (getNativelyIdentitySource()) return;
  const identity = createNativelyIdentity({
    readHardwareId,
    readLicence: () => licenseManager()?.getLicenceForIdentity?.(),
  });
  const identify = gumroadIdentifier();
  const presence = evidencePresence();
  setNativelyIdentitySource({
    headers: identity.headers,
    setLicence: identity.setLicence,
    gumroadConfirmed: (key) => { void identify(key); },
    licenceActivated: (licence) => presence.licenceActivated(licence),
  });
  setTimeout(identity.load, readAfterMs).unref?.();
  setTimeout(() => {
    presence.dailyTick();
    setInterval(presence.dailyTick, DAILY_EVERY_MS).unref?.();
  }, readAfterMs + DAILY_FIRST_AFTER_MS).unref?.();
}
