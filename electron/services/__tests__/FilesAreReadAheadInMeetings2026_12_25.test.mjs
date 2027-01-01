// A meeting's first question should not wait for the disk: the active mode's files are read ahead
// 2.5 s after the meeting starts, and when the mode changes during one (2026-12-25). Not outside a
// meeting: the vectors of large files take memory (25 MB for five files of 200 pages).
import { test, describe, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import { loadHandlers, compiled, stub, sleep } from './ipcHandlersHarness.mjs';

for (const k of ['log', 'warn', 'info', 'error']) console[k] = () => {};
let inMeeting = false;
const h = loadHandlers({ appState: { getIsMeetingActive: () => inMeeting }, inside: ['ModesManager'] });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50); });

const calls = [];
const listen = (ModesManager) => {
  ModesManager.prototype.prewarmModeReferenceIndex = async () => { await sleep(5); calls.push('index'); };
  ModesManager.prototype.readActiveReferencesAhead = async () => { calls.push('read ahead'); };
};

describe('a mode is chosen', () => {
  const w = h.windowOf(1);
  listen(h.inside.ModesManager);
  const choose = async () => {
    calls.length = 0;
    const mode = h.inside.ModesManager.getInstance().getModes().find((m) => m.templateType === 'general');
    assert.deepEqual(await w.invoke('modes:set-active', mode.id), { success: true });
    await sleep(40);
    return [...calls];
  };
  test('during a meeting: its files are indexed, then read ahead', async () => {
    inMeeting = true;
    assert.deepEqual(await choose(), ['index', 'read ahead']);
  });
  test('without a meeting they are only indexed', async () => {
    inMeeting = false;
    assert.deepEqual(await choose(), ['index']);
  });
});

describe('a meeting starts', () => {
  const file = compiled('IntelligenceManager.js');
  const loadJs = Module._extensions['.js'];
  Module._extensions['.js'] = (m, name) => (name === file
    ? m._compile(`${fs.readFileSync(name, 'utf8')}\n;init_ModesManager(); module.exports.__modes = ModesManager;`, name)
    : loadJs(m, name));
  const { IntelligenceManager, __modes } = h.require(file);
  Module._extensions['.js'] = loadJs;
  listen(__modes);
  const manager = new IntelligenceManager(stub());

  test('the files are read ahead 2.5 s later, once for each meeting', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      calls.length = 0;
      manager.beginMeetingConversation('one');
      mock.timers.tick(2400);
      assert.deepEqual(calls, []);
      mock.timers.tick(200);
      assert.deepEqual(calls, ['read ahead']);
      manager.beginMeetingConversation('two');
      mock.timers.tick(2600);
      assert.equal(calls.length, 2);
    } finally { mock.timers.reset(); }
  });
  test('not when the meeting is over by then', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      calls.length = 0;
      manager.beginMeetingConversation('short');
      manager.engine.endMeetingConversation();
      mock.timers.tick(5000);
      assert.deepEqual(calls, []);
    } finally { mock.timers.reset(); }
  });
});
