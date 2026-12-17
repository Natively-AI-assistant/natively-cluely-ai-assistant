import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPILED = path.join(ROOT, 'dist-electron/electron/services/FunnelTelemetry.js');
const HAVE_BUILD = fs.existsSync(COMPILED);
const PRO_LINK = 'https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA';
const ENV_KEYS = ['NATIVELY_FUNNEL_ENDPOINT', 'NATIVELY_FUNNEL_ENABLED', 'NATIVELY_API_URL'];

const origLoad = Module._load;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const origFetch = globalThis.fetch;

/** Load a fresh FunnelTelemetry against a fresh user-data directory. */
function load({ packaged = true, settings, env = {}, state } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'funnel-speech-'));
  if (settings) fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
  if (state) fs.writeFileSync(path.join(userData, 'funnel_state.json'), JSON.stringify(state));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  const noop = () => {};
  const fakeElectron = {
    app: {
      getPath: () => userData, getAppPath: () => ROOT, isPackaged: packaged,
      getVersion: () => '9.9.9-test', getName: () => 'natively',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(), isReady: () => true,
    },
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: noop, on: noop },
    shell: {}, dialog: {}, nativeTheme: { on: noop }, screen: { on: noop },
  };
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return origLoad.call(this, request, ...rest);
  };
  delete require.cache[COMPILED];
  // SettingsManager anchors its instance on globalThis so every bundle in a
  // process shares one. A fresh case needs a fresh one, read from ITS settings file.
  delete globalThis.__nativelySettingsManagerV1__;
  const { FunnelTelemetry } = require(COMPILED);
  const ft = FunnelTelemetry.getInstance();
  const posts = [];
  // The registration a real server would do: a challenge (easy here), then a
  // token for a solved one. `server` lets a case change how the server answers.
  const registrations = [];
  const server = { funnelStatus: 200, tokens: 0 };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(init.body);
    if (u.endsWith('/challenge')) {
      registrations.push({ url: u, body, headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ ok: true, challenge: `fic1.test${registrations.length}.sig`, difficulty: 6 }) };
    }
    if (u.endsWith('/register')) {
      registrations.push({ url: u, body, headers: init.headers });
      server.tokens++;
      return { ok: true, status: 200, json: async () => ({ ok: true, install_token: `fit1.token${server.tokens}.sig` }) };
    }
    posts.push({ url: u, headers: init.headers, events: body.events });
    if (server.funnelStatus !== 200) return { ok: false, status: server.funnelStatus, json: async () => ({ ok: false, error: 'install_token_invalid' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, rejected_ids: [] }) };
  };
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(userData, name), 'utf8')); } catch { return null; } };
  return {
    ft, userData, posts, registrations, server,
    queue: () => read('funnel_queue.json')?.events ?? [],
    state: () => read('funnel_state.json'),
    installId: () => { try { return fs.readFileSync(path.join(userData, 'install_id.txt'), 'utf8').trim(); } catch { return null; } },
  };
}


// speech_failed and meeting_ended.transcripts (2026-12-15). A 771-minute
// meeting with no transcript (auth_required on a stranded trial key) reached
// nobody: the funnel said a meeting happened and nothing about speech.

const SNAPSHOT = { entitlement: 'byok', hasOwnAi: true, hasApiKey: false, hasPro: false, meetingAi: 'own' };
const of = (h, type) => h.queue().filter((e) => e.event_type === type);

describe('speech_failed + meeting_ended.transcripts (2026-12-15)', { skip: HAVE_BUILD ? false : 'run `npm run build:electron` first' }, () => {
  afterEach(() => {
    Module._load = origLoad;
    globalThis.fetch = origFetch;
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  });

  test('meeting_ended carries how many transcript lines the meeting produced, counted only inside it', () => {
    const h = load({ state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.transcriptFinal(); // before the meeting: not counted
    h.ft.meetingStarted(0);
    h.ft.transcriptFinal(); h.ft.transcriptFinal(); h.ft.transcriptFinal();
    h.ft.meetingEnded(0);
    h.ft.transcriptFinal(); // after: not counted
    h.ft.meetingStarted(0);
    h.ft.meetingEnded(0);
    const ended = of(h, 'meeting_ended');
    assert.equal(ended[0].props.transcripts, 3);
    assert.equal(ended[1].props.transcripts, 0, 'a meeting with no transcript says 0, not nothing');
  });

  test('speech_failed: cause, route, channel, in_meeting; once per cause per day; never a message', () => {
    const h = load({ state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted(0);
    assert.equal(h.ft.speechFailed('auth', 'natively', 'system'), 'queued');
    assert.equal(h.ft.speechFailed('auth', 'natively', 'mic'), 'duplicate');
    assert.equal(h.ft.speechFailed('quota', 'deepgram', 'mic'), 'queued');
    assert.equal(h.ft.speechFailed('local_unavailable', 'local-whisper', 'system'), 'queued');
    assert.equal(h.ft.speechFailed('auth_required', 'natively', 'system'), 'invalid', 'a server code is not a cause');
    assert.equal(h.ft.speechFailed('Invalid API key', 'natively', 'system'), 'invalid');
    const failed = of(h, 'speech_failed');
    assert.deepEqual(failed.map((e) => e.props), [
      { cause: 'auth', stt: 'natively', channel: 'system', in_meeting: true },
      { cause: 'quota', stt: 'own', channel: 'mic', in_meeting: true },
      { cause: 'local_unavailable', stt: 'local', channel: 'system', in_meeting: true },
    ]);
  });

  test('speech and answer failures share the once-a-day list without colliding', () => {
    const h = load({ state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    assert.equal(h.ft.answerFailed('auth'), 'queued');
    assert.equal(h.ft.speechFailed('auth', 'natively', 'system'), 'queued', 'an answer auth failure does not hide a speech one');
    assert.equal(h.ft.answerFailed('auth'), 'duplicate');
    assert.deepEqual(h.state().failuresReported, ['auth', 'stt:auth']);
  });

  test('a new day reports the same speech cause again', () => {
    const h = load({ state: { firstRunSent: true, failuresDay: '2020-01-01', failuresReported: ['stt:auth'] } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    assert.equal(h.ft.speechFailed('auth', 'natively', 'system'), 'queued');
  });

  test('with Usage statistics off a speech failure records nothing', () => {
    const h = load({ settings: { telemetryEnabled: false } });
    assert.equal(h.ft.speechFailed('auth', 'natively', 'system'), 'disabled');
    assert.deepEqual(h.queue(), []);
  });

  test('a development (unpackaged) build reports nothing to production', () => {
    const h = load({ packaged: false, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    assert.equal(h.ft.speechFailed('auth', 'natively', 'system'), 'disabled');
  });
});

// The wiring in main.ts (source patterns: the handler needs a live provider to run).
describe('main.ts reports speech stops and counts transcript lines', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  test('every place that tells the overlay "failed" reports speech_failed, with the verdict and never the message', () => {
    assert.match(src, /if \(isAuthError \|\| isLocalSttUnavailable\) \{[\s\S]{0,200}reportSpeechFailed\(\{ kind: verdict\.kind \}\);/);
    assert.match(src, /if \(failover\.engage\(isQuotaError \? 'quota' : 'errors'\)\) return;\s+_lastState = 'failed';\s+reportSpeechFailed\(\{ kind: 'gave_up', quota: isQuotaError \}\);/);
    assert.match(src, /st\.reason === 'exhausted'\) \{\s+_lastState = 'failed';\s+reportSpeechFailed\(\{ kind: 'gave_up', quota: failoverCause === 'quota' \}\);/);
    assert.match(src, /speechFailed\(\s*speechFailureCause\(stop\), effectiveSttId, speaker === 'user' \? 'mic' : 'system'\)/);
    assert.ok(!/speechFailed\([^)]*errorMessage/.test(src), 'no message reaches it');
  });
  test('a final line is counted on the live path and the recovery path', () => {
    assert.match(src, /if \(payload\.final\) \{\s+\/\/ meeting_ended\.transcripts[^\n]*\n\s+try \{ require\('\.\/services\/FunnelTelemetry'\)\.funnelTelemetry\.transcriptFinal\(\); \}/);
    assert.match(src, /if \(!inserted\) return;\s+\/\/ A recovered line[^\n]*\n\s+try \{ require\('\.\/services\/FunnelTelemetry'\)\.funnelTelemetry\.transcriptFinal\(\); \}/);
  });
});
