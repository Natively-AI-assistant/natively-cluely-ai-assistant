// The speech clients of a running meeting are replaced (2026-12-25): the
// computer wakes up, a key or the provider changes, a trial starts or ends.
//
// 1. The sentence on screen went with the old client, and what was said since
//    the last line was never sent again. In simulated meetings with a sleep of
//    40 s to an hour: 66 to 159 of 4,195 words, now 1.
// 2. A new user's first meeting begins without transcription; the trial that
//    starts with it switches it on. Its recovery stayed off until the next
//    meeting.
// 3. A meeting kept without audio (Ambient AI Chat) opened the microphone when
//    a trial started or ended, or a pack was used up, by itself.
//
// The real methods run here, cut out of main.ts, on fake captures. Same code on
// macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { methodBody, readSource } from '../../utils/__tests__/_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const main = readSource('electron/main.ts');
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/audio/sttGapRecovery.js');
const { SttGapRecoveryCoordinator, LOCAL_STT_PROVIDERS, GAP_DEFAULTS } = await import(pathToFileURL(dist).href);

const RATE = 16_000;
/** 100 ms of a voice, or of the zeros the capture sends in a pause. */
const sound = (rms) => { const b = Buffer.alloc(RATE / 10 * 2); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(i % 4 ? rms : -rms, i); return b; };

function recovery() {
  let now = 1_000_000;
  const timers = [];
  const kept = [];
  const asked = [];
  const gap = new SttGapRecoveryCoordinator({
    transcribers: () => [{ id: 'fake', kind: 'same-provider', transcribe: async (clip) => { asked.push(clip); return ''; } }],
    onRecovered: () => true,
    onCutOff: (source, line) => kept.push({ source, ...line }),
    restartStt() {},
    watchdogEnabled: () => false,
    saysWhenOpen: () => true,
    now: () => now,
    schedule: (fn, ms) => timers.push({ at: now + ms, fn }),
    log() {},
  });
  const pass = async (ms) => {
    now += ms;
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) if (t.at <= now) t.fn(); else timers.push(t);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  const hear = (source, ms, rms) => { for (let t = 0; t < ms; t += 100) { now += 100; gap.onAudio(source, sound(rms), RATE); } };
  return { gap, kept, asked, pass, hear, sleep: (ms) => { now += ms; }, now: () => now };
}

test('an hour asleep in the middle of a sentence: what was heard of it is kept, at its own time', async () => {
  const r = recovery();
  r.gap.startMeeting();
  r.hear('system', 3_000, 900);
  r.gap.onTranscript('system', 'so tell me about the largest', false);
  const said = r.now();
  r.hear('system', 1_000, 900);
  r.sleep(3_600_000);
  r.gap.onReplaced('system', true);
  assert.deepEqual(r.kept, [{ source: 'system', text: 'so tell me about the largest', atMs: said, late: true }]);
  await r.pass(GAP_DEFAULTS.settleMs + 100);
  assert.equal(r.asked.length, 1, 'and its end is heard again');
});

test('text the provider took back long before is not kept', () => {
  const r = recovery();
  r.gap.startMeeting();
  r.hear('system', 1_000, 900);
  r.gap.onTranscript('system', 'thank you for watching', false);
  r.hear('system', GAP_DEFAULTS.cutOffMaxAgeMs + 1_000, 0);
  r.gap.onReplaced('system', true);
  assert.deepEqual(r.kept, []);
});

test('a local model keeps the sentence and is not loaded a second time to hear the rest', async () => {
  const r = recovery();
  r.gap.startMeeting();
  r.hear('mic', 2_000, 900);
  r.gap.onTranscript('mic', 'we moved the whole billing', false);
  r.hear('mic', 1_000, 900);
  r.gap.onReplaced('mic', false);
  assert.equal(r.kept.length, 1);
  await r.pass(GAP_DEFAULTS.settleMs + 100);
  assert.equal(r.asked.length, 0);
});

test('nothing on screen and nothing said: a new client costs nothing', async () => {
  const r = recovery();
  r.gap.startMeeting();
  r.hear('mic', 2_000, 900);
  r.gap.onTranscript('mic', 'we moved the whole billing', true);
  r.hear('mic', 4_000, 0);
  r.gap.onReplaced('mic', true);
  await r.pass(GAP_DEFAULTS.settleMs + 100);
  assert.deepEqual(r.kept, []);
  assert.equal(r.asked.length, 0);
});

// ── main.ts ──────────────────────────────────────────────────────────────

const quiet = { log() {}, warn() {}, error() {} };

function rig({ provider = 'deepgram', recovering = true, withoutAudio = false } = {}) {
  const made = [];
  const told = [];
  const Capture = class extends EventEmitter {
    constructor(kind) { super(); this.kind = kind; made.push(this); }
    start() { this.started = true; }
    async whenOpen() {}
    stop() {}
    disablePreWarm() {}
    destroy() { this.destroyed = true; }
  };
  const settings = { provider };
  const client = () => (settings.provider === 'none' ? null : Object.assign(new EventEmitter(), { start() { told.push('client starts'); }, stop() {} }));
  const methods = ['reconfigureSttProvider', '_doReconfigureSttProvider', 'startCaptureChannels', 'whenMicFailsToOpen', 'sttClientsReplaced', 'restartCapturesAfterResume'];
  const scope = {
    console: quiet, LOCAL_STT_PROVIDERS,
    MicrophoneCapture: class extends Capture { constructor() { super('mic'); } },
    SystemAudioCapture: class extends Capture { constructor() { super('system'); } },
    resolveMacSystemAudioCapability: async () => ({ effectiveDenied: false }),
    formatPermissionMessage: String, permissionTitleKey: String,
    require: (id) => { assert.equal(id, './services/CredentialsManager'); return { CredentialsManager: { getInstance: () => ({ getSttProvider: () => settings.provider }) } }; },
  };
  const { code } = transformSync(`class X {${methods.map((m) => methodBody(main, m)).join('\n')}\n}`, { loader: 'ts', target: 'es2022' });
  const X = new Function(...Object.keys(scope), `${code}; return X;`)(...Object.values(scope));
  const app = Object.assign(Object.create(X.prototype), {
    _sttReconfigureChain: Promise.resolve(),
    isMeetingActive: true, _meetingGeneration: 1, _audioInitPromise: null,
    _meetingAudioRequest: { inputDeviceId: 'a', outputDeviceId: 'b' },
    _meetingWithoutAudio: withoutAudio,
    microphoneCapture: withoutAudio ? null : new Capture('mic'), systemAudioCapture: withoutAudio ? null : new Capture('system'),
    googleSTT: client(), googleSTT_User: client(),
    meetingAudio: { captureFailed() {} },
    sendAudioCaptureFailed: (p) => told.push(p), sendSystemAudioPermissionDenied() {}, broadcastDeviceSelection() {}, broadcast() {},
    wireMicCapture() {}, wireSystemCapture() {}, followedInputDeviceId: (id) => id, connectedOutputDeviceId: async (id) => id, releaseOrphanedRebuild() {},
    setMeetingWithoutAudio(v) { this._meetingWithoutAudio = v; }, meetingHearsNow() {},
    createSTTProvider: client,
    async reconfigureAudio() { this.microphoneCapture = new Capture('mic'); this.systemAudioCapture = new Capture('system'); },
    async setupSystemAudioPipeline() { this.googleSTT ??= client(); this.googleSTT_User ??= client(); },
    sttGap: {
      on: recovering,
      isActive() { return this.on; },
      startMeeting() { this.on = true; told.push('recovery starts'); },
      onReplaced: (source, hearAgain) => told.push(`${source} replaced${hearAgain ? '' : ', local'}`),
    },
  });
  return { app, settings, told, made, running: () => made.filter((c) => c.started && !c.destroyed).map((c) => c.kind) };
}

test('waking up: the recovery hears of both new clients, after they have started', async () => {
  const { app, told } = rig();
  await app.restartCapturesAfterResume();
  assert.deepEqual(told, ['client starts', 'client starts', 'system replaced', 'mic replaced']);
});

test('another provider in a running meeting: the same, and a local model is told apart', async () => {
  const a = rig();
  a.settings.provider = 'soniox';
  await a.app.reconfigureSttProvider();
  assert.deepEqual(a.told, ['client starts', 'client starts', 'system replaced', 'mic replaced']);
  const b = rig();
  b.settings.provider = 'local-whisper';
  await b.app.reconfigureSttProvider();
  assert.deepEqual(b.told.slice(2), ['system replaced, local', 'mic replaced, local']);
  const c = rig();
  c.settings.provider = 'none';
  await c.app.reconfigureSttProvider();
  assert.deepEqual(c.told, [], 'transcription switched off');
});

test('a first meeting: the trial switches transcription on, and its recovery with it', async () => {
  const { app, settings, told } = rig({ provider: 'none', recovering: false });
  settings.provider = 'natively';
  await app.reconfigureSttProvider({ keepWithoutAudio: true });
  assert.deepEqual(told, ['client starts', 'client starts', 'recovery starts']);
});

test('a meeting without cloud transcription stays without recovery', async () => {
  const { app, told } = rig({ provider: 'local-whisper', recovering: false });
  await app.reconfigureSttProvider();
  assert.ok(!told.includes('recovery starts'));
});

test('a meeting kept without audio: nothing that happens by itself opens the microphone', async () => {
  const { app, settings, told, running } = rig({ provider: 'none', recovering: false, withoutAudio: true });
  settings.provider = 'natively';
  await app.reconfigureSttProvider({ keepWithoutAudio: true });
  assert.deepEqual(running(), []);
  assert.deepEqual(told, []);
  assert.equal(app._meetingWithoutAudio, true, 'and the overlay goes on saying that the mic is off');
  assert.equal(app.googleSTT, null, '"Turn on mic" builds the clients with the new key');
});

test('a speech engine picked in Settings still starts it', async () => {
  const { app, settings, running } = rig({ withoutAudio: true });
  settings.provider = 'soniox';
  await app.reconfigureSttProvider();
  assert.deepEqual(running(), ['mic', 'system']);
  assert.equal(app._meetingWithoutAudio, false);
});

test('the callers nobody asked for say so', () => {
  const ipc = readSource('electron/ipcHandlers.ts');
  const part = (from, to) => { const a = ipc.indexOf(from); assert.ok(a > 0, from); return ipc.slice(a, ipc.indexOf(to, a)); };
  const keeps = /reconfigureSttProvider\(\{ keepWithoutAudio: true \}\)/;
  assert.match(part('const endExpiredTrialRuntime = async', 'syncNativelyModelRuntime = '), keeps, 'a trial ends');
  assert.match(part('applyStt: async () => {', 'goneConfirmed'), keeps, 'the app changes to another key');
  assert.match(part('const resyncNativelyKeyInUse = async', '[PackFallback] voice rebuild failed'), keeps, 'a pack is used up');
  assert.match(part("await step('speech provider'", ');\n'), keeps, 'the trial is ended for own keys');
  const start = part('async function startTrialFlow(', "safeHandle('trial:status'");
  assert.match(start, keeps, 'a trial starts');
  assert.match(start, /rebuildSttIfCredentialsChanged\('Free trial started', \{ keepWithoutAudio: true \}\)/);
});
