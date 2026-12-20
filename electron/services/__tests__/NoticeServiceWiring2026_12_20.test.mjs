// Server notices (2026-12-20), Task 11: the main-process wiring around the
// pure notice client. Source-level, so it runs the same on macOS and Windows CI
// and needs no Electron: service → IPC → preload → renderer types, plus the
// triggers (launch, launcher shown, identity change, server version header).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const IPC = read('electron/ipcHandlers.ts');
const PRELOAD = read('electron/preload.ts');
const TYPES = read('src/types/electron.d.ts');
const MAIN = read('electron/main.ts');
const SERVICE = read('electron/services/notices/NoticeService.ts');

/** The body of `name` up to the next top-level-ish marker, for scoped checks. */
const section = (src, start, end) => {
  const a = src.indexOf(start);
  assert.ok(a >= 0, `found ${start}`);
  const b = end ? src.indexOf(end, a + start.length) : -1;
  return src.slice(a, b > a ? b : a + 4000);
};

test('the three notice IPC handlers are registered', () => {
  assert.match(IPC, /safeHandle\('notices:get-current'/);
  assert.match(IPC, /safeHandle\('notices:check-if-due'/);
  assert.match(IPC, /safeHandle\('notices:record'/);
});

test('notices:check-if-due always uses the launcher_shown trigger, whatever the renderer sends', () => {
  const h = section(IPC, "safeHandle('notices:check-if-due'", "safeHandle('notices:record'");
  assert.match(h, /checkIfDue\('launcher_shown'\)/);
});

test('notices:record feeds the card ledger and funnel telemetry like other cards', () => {
  const full = section(IPC, "safeHandle('notices:record'", '\n  });\n');
  const accepted = full.indexOf('if (!accepted) return');
  assert.ok(accepted > 0, 'ledger and telemetry only for a record the client accepted');
  assert.ok(full.indexOf("record('server_notice', 'shown')") > accepted);
  assert.ok(full.indexOf("funnelTelemetry.track('card'") > accepted);
  assert.match(full, /CardLedger\.getInstance\(\)\.record\('server_notice', 'shown'\)/);
  assert.match(full, /funnelTelemetry\.track\('card', \{ id: 'server_notice', outcome/);
});

test('notices:changed is sent to the launcher window', () => {
  assert.match(IPC, /getLauncherWindow\(\)[\s\S]{0,200}webContents\.send\('notices:changed'\)/);
});

test('preload exposes the four functions and the renderer types match', () => {
  for (const name of ['noticesGetCurrent', 'noticesCheckIfDue', 'noticesRecord', 'onNoticesChanged']) {
    assert.match(PRELOAD, new RegExp(`${name}: \\(`), `${name} in preload`);
    assert.match(TYPES, new RegExp(`${name}\\??: \\(`), `${name} in electron.d.ts`);
  }
  assert.match(PRELOAD, /ipcRenderer\.invoke\('notices:get-current'\)/);
  assert.match(PRELOAD, /ipcRenderer\.invoke\('notices:check-if-due'\)/);
  assert.match(PRELOAD, /ipcRenderer\.invoke\('notices:record', campaignId, event, meta\)/);
  assert.match(PRELOAD, /ipcRenderer\.on\('notices:changed', sub\)/);
  assert.match(PRELOAD, /ipcRenderer\.removeListener\('notices:changed', sub\)/);
});

test('fetchKeyUsage reads the x-natively-notices header into noteServerVersion', () => {
  const h = section(IPC, 'const fetchKeyUsage = async', 'const resyncNativelyKeyInUse');
  assert.match(h, /res\.headers\.get\('x-natively-notices'\)/);
  assert.match(h, /noteServerVersion\(/);
});

test('a credentials change reaches the identity trigger without flapping', () => {
  const h = section(IPC, 'const broadcastCredentialsChanged = (): void => {', '};');
  assert.match(h, /NoticeService\.getInstance\(\)\.noteCredentialsChanged\(\)/);
  // the service forces a check only when the identity fingerprint moved
  const n = section(SERVICE, 'noteCredentialsChanged(): void', '\n  }\n');
  assert.match(n, /identityFingerprint\(\)/);
  assert.match(n, /checkIfDue\('identity_changed', \{ force: true \}\)/);
});

test('the service starts after IPC is ready and flushes on quit', () => {
  const init = MAIN.indexOf('initializeIpcHandlers(appState)');
  const start = MAIN.indexOf('NoticeService.getInstance().start()');
  assert.ok(init > 0 && start > init, 'started after initializeIpcHandlers');
  assert.match(MAIN, /const stopNotices = \(\) => \{[\s\S]{0,200}NoticeService\.getInstance\(\)\.shutdown\(\)/);
  assert.match(MAIN, /app\.once\('before-quit', \(\) => \{\s*clearTimeout\(noticesStartTimer\);\s*stopNotices\(\);/);
  assert.match(MAIN, /process\.once\('exit', stopNotices\)/);
});

test('NoticeService has no platform branch: the platform is only sent as data', () => {
  assert.doesNotMatch(SERVICE, /process\.platform\s*[!=]==?/);
  assert.doesNotMatch(SERVICE, /\b(darwin|win32)\b/);
  assert.match(SERVICE, /\['x-natively-platform'\] = process\.platform;/);
});

test('development launches never call production: only NATIVELY_NOTICES_URL, and test keys only when unpackaged', () => {
  assert.match(SERVICE, /dev\s*=\s*[^;]*!app\.isPackaged/);
  const ep = section(SERVICE, 'private endpoint(): string | null {', '\n  }\n');
  assert.match(ep, /if \(this\.dev\)[\s\S]*NATIVELY_NOTICES_URL/);
  assert.match(ep, /\/v1\/notices/);
  const k = section(SERVICE, 'private loadKeys(): readonly NoticeKeyEntry[] {', '\n  }\n');
  assert.match(k, /if \(!this\.dev\) return NOTICE_PUBLIC_KEYS/);
  assert.match(k, /NATIVELY_NOTICES_TEST_KEYS/);
});

test('request headers follow the brief', () => {
  for (const h of [
    "'x-natively-key'", "'x-trial-token'", "'x-install-id'", "'x-install-token'",
    "'x-natively-app-version'", "'x-natively-build'", "'x-natively-own-keys'",
    "'x-natively-notice-schema'", "'If-None-Match'",
  ]) assert.ok(SERVICE.includes(h), h);
  assert.match(SERVICE, /nativelyIdentityHeaders\(/);
  assert.match(SERVICE, /String\(RENDERER_SCHEMA_VERSION\)/);
  assert.match(SERVICE, /buildKind\(\) === 'dev' \? 'dev' : 'release'/);
  // install id and token only with Usage statistics on
  assert.match(SERVICE, /get\('telemetryEnabled'\) !== false/);
});

test('timeouts, image origin and size cap', () => {
  assert.match(SERVICE, /REQUEST_TIMEOUT_MS = 10_000/);
  assert.match(SERVICE, /IMAGE_TIMEOUT_MS = 15_000/);
  assert.match(SERVICE, /startsWith\(NOTICE_IMAGE_BASE\)/);
  assert.match(SERVICE, /MAX_IMAGE_BYTES/);
  assert.match(SERVICE, /new AbortController\(\)/);
  assert.match(SERVICE, /redirect: 'error'/);
  // the check and the events post refuse redirects too (final review I3), not only pictures
  const req = section(SERVICE, 'private async request(', 'private async postEvents(');
  assert.match(req, /method: 'GET', headers, redirect: 'error'/);
  const post = section(SERVICE, 'private async postEvents(', 'private async fetchImage(');
  assert.match(post, /redirect: 'error'/);
  assert.doesNotMatch(SERVICE, /res\.text\(\)/, 'the check answer is read with a byte cap');
});

test('storage is one file in userData, written atomically and debounced', () => {
  assert.match(SERVICE, /const FILE_NAME = 'server-notices\.json'/);
  assert.match(SERVICE, /path\.join\(this\.dirOverride \?\? app\.getPath\('userData'\), FILE_NAME\)/);
  assert.match(SERVICE, /rename/);
  assert.match(SERVICE, /SAVE_DEBOUNCE_MS = 500/);
});

test('the renderer gets only data: URLs of allowed picture types, never envelopes', () => {
  assert.match(SERVICE, /png: 'image\/png'/);
  assert.match(SERVICE, /jpg: 'image\/jpeg'/);
  assert.match(SERVICE, /jpeg: 'image\/jpeg'/);
  assert.match(SERVICE, /webp: 'image\/webp'/);
  assert.match(SERVICE, /`data:\$\{mime\};base64,/);
  const cur = section(SERVICE, 'current(): RendererNotice | null {', '\n  }\n');
  assert.doesNotMatch(cur, /envelope/);
});
