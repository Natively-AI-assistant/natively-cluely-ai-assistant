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
  assert.match(h, /noteNoticesVersion\(res\)/);
  const hooks = read('electron/services/notices/noticeHooks.ts');
  assert.match(hooks, /NOTICES_VERSION_HEADER = 'x-natively-notices'/);
  assert.match(hooks, /headers\?\.get\?\.\(NOTICES_VERSION_HEADER\)/);
  assert.match(hooks, /noteServerVersion\(v\)/);
});

test('finding 3: every keyed natively-api response in electron/ passes x-natively-notices on', () => {
  // the regular usage read (most paying users), not only the pack fallback's
  const usage = section(IPC, "safeHandle('get-natively-usage'", "safeHandle('get-natively-upgrade-link'");
  assert.match(usage, /const res = await fetch\(`\$\{NATIVELY_API_BASE\}\/v1\/usage`[\s\S]{0,600}observeKeyUsage\(key, res\.status\);\s*\/\/[^\n]*\n\s*noteNoticesVersion\(res\);/);
  assert.match(section(IPC, "safeHandle('get-natively-upgrade-link'", "safeHandle('natively-yearly-upgrade'"), /noteNoticesVersion\(res\)/);
  assert.match(section(IPC, "safeHandle('natively-yearly-upgrade'", "safeHandle('invalidate-natively-usage-cache'"), /noteNoticesVersion\(res\)/);
  for (const [file, count] of [
    ['electron/services/proEntitlementWiring.ts', 1],
    ['electron/services/packs/packClockWiring.ts', 2],
    ['electron/services/UsageOutbox.ts', 1],
    ['electron/rag/providers/NativelyEmbeddingProvider.ts', 1],
    ['electron/LLMHelper.ts', 2],
  ]) {
    const src = read(file);
    assert.match(src, /from '[./]+(?:services\/)?notices\/noticeHooks'/, `${file} imports the hook`);
    assert.equal((src.match(/noteNoticesVersion\((res|response)\)/g) || []).length, count, file);
  }
  // the hook imports nothing, so any module may call it
  assert.doesNotMatch(read('electron/services/notices/noticeHooks.ts'), /^import /m);
  assert.match(SERVICE, /const SLOT = NOTICE_SERVICE_SLOT;/);
});

test('finding 6: every stored-licence write or removal reaches the identity trigger', () => {
  const id = read('electron/services/nativelyIdentity.ts');
  const fn = section(id, 'export function storedLicenceChanged', '\n}\n');
  assert.match(fn, /setLicence\(licence\)[\s\S]*noticeCredentialsChanged\(\)/, 'after the licence header is updated');
  assert.match(read('electron/services/notices/noticeHooks.ts'), /export function noticeCredentialsChanged\(\): void \{\s*try \{ service\(\)\?\.noteCredentialsChanged\(\); \}/);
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
  assert.match(k, /const compiled = this\.opts\.keys \?\? NOTICE_PUBLIC_KEYS;\s*if \(!this\.dev\) return compiled;/);
  assert.match(k, /NATIVELY_NOTICES_TEST_KEYS/);
});

test('request headers follow the brief', () => {
  for (const h of [
    "'x-natively-key'", "'x-trial-token'", "'x-install-id'", "'x-install-token'",
    "'x-natively-app-version'", "'x-natively-build'", "'x-natively-own-keys'",
    "'x-natively-notice-schema'", "'If-None-Match'",
  ]) assert.ok(SERVICE.includes(h), h);
  assert.match(SERVICE, /nativelyIdentityHeaders\)\(url\)/);
  // finding 7: never the whole identity set (it carries x-natively-device)
  assert.doesNotMatch(SERVICE, /Object\.assign\(h, nativelyIdentityHeaders/);
  assert.doesNotMatch(SERVICE, /\.\.\.nativelyIdentityHeaders\(/);
  assert.match(SERVICE, /String\(RENDERER_SCHEMA_VERSION\)/);
  assert.match(SERVICE, /noticeBuild\(buildKind\(\), isCoreOnlyBuild\(\)\)/);
  // install id and token only with Usage statistics on
  assert.match(SERVICE, /get\('telemetryEnabled'\) !== false/);
});

test('timeouts, image origin and size cap', () => {
  assert.match(SERVICE, /REQUEST_TIMEOUT_MS = 10_000/);
  assert.match(SERVICE, /IMAGE_TIMEOUT_MS = 15_000/);
  // the one trusted folder: NOTICE_IMAGE_BASE in a packaged app (noticeImageBase, 2026-12-21)
  assert.match(SERVICE, /noticeImageBase\(\{ packaged: !this\.dev, env: /);
  assert.match(SERVICE, /const base = this\.imageBase\(\);\s*if \(typeof url !== 'string' \|\| !url\.startsWith\(base\)\) return null;/);
  assert.match(SERVICE, /res\.url && !res\.url\.startsWith\(base\)/);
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

test('item 2: a test showing writes no card-ledger entry (no 24 h promo hold); its events still go', () => {
  const full = section(IPC, "safeHandle('notices:record'", '\n  });\n');
  assert.match(full, /const test = notices\.isTestShowing\(campaignId, noticeMeta\);/);
  const ledger = full.indexOf("record('server_notice', 'shown')");
  assert.ok(ledger > 0);
  assert.match(full.slice(0, ledger), /if \(event === 'shown' && !test\) \{[\s\S]*$/);
  // the record itself (the notice events) is not gated on test
  assert.match(full, /const accepted = notices\.record\(campaignId, event as [^,]+, noticeMeta\);/);
});

test('item 4: notices:record passes the drawn version on to the service (bounded string only)', () => {
  const full = section(IPC, "safeHandle('notices:record'", '\n  });\n');
  assert.match(full, /typeof rawVersion === 'string' && rawVersion\.length <= 64\) noticeMeta\.version = rawVersion/);
  assert.match(PRELOAD, /meta\?: \{ buttonId\?: string; version\?: string \}\) => ipcRenderer\.invoke\('notices:record', campaignId, event, meta\)/);
  assert.match(TYPES, /noticesRecord: \(campaignId: string, event: [^)]*meta\?: \{ buttonId\?: string; version\?: string \}\)/);
  assert.match(SERVICE, /isTestShowing\(campaignId: string, meta\?: \{ version\?: string \}\): boolean/);
});

test('item 9: the remaining keyed calls pass x-natively-notices on too (reviews, share link, repo briefs, training upload)', () => {
  const review = read('electron/services/ReviewService.ts');
  assert.match(review, /import \{ noteNoticesVersion \} from "\.\/notices\/noticeHooks"/);
  // every call (prompt state, usage, events, submit, testimonial) passes its answer on;
  // each stays a plain fetch(url, ...) so the identity-header contract scan
  // (NativelyIdentity2026_12_17) still sees where the headers go
  const awaits = review.match(/\bawait fetch\(/g) || []
  assert.ok(awaits.length >= 6, `found ${awaits.length}`)
  assert.equal((review.match(/noteNoticesVersion\(await fetch\(/g) || []).length, awaits.length, 'no bare fetch left')
  assert.doesNotMatch(review, /return fetch\(/);
  assert.doesNotMatch(review, /keyedFetch/);

  const share = read('electron/services/outputs/shareLink.ts');
  const create = section(share, 'export async function createShareLink', '\n}\n');
  assert.match(create, /fetchImpl: withNoticesVersion\(opts\.fetchImpl \?\? /);

  const repo = read('electron/services/repoBrief/repoBriefClient.ts');
  assert.match(repo, /const fetchImpl = withNoticesVersion\(rawFetch\);/);

  const up = section(MAIN, 'public trainingUploader(): TrainingUploader {', 'T.setTrainingMeetingSink');
  assert.match(up, /fetchImpl: withNoticesVersion\(/);

  // the wrapper returns the answer untouched and reads only the header
  const hooks = read('electron/services/notices/noticeHooks.ts');
  const w = section(hooks, 'export function withNoticesVersion', '\n}\n');
  assert.match(w, /const res = await fetchImpl\(\.\.\.args\);\s*noteNoticesVersion\(/);
  assert.match(w, /return res;/);
});
