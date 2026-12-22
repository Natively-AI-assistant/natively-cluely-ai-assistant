// A second launch never builds AppState, and shows the window from a fresh
// task once start-up has created it (utils/secondInstanceGate.ts).
//
// The bug (Windows 3.2.1-3.3.1 start-up telemetry, 2026-12-22): on Windows,
// Electron emits 'second-instance' inside the window procedure that receives
// the second launch's WM_COPYDATA, so it can fire in the middle of the AppState
// constructor. The old handler called AppState.getInstance() there, built a
// second AppState, and the first failed with "Attempted to register a second
// handler for 'keybinds:get-all'". macOS posts the event as its own task, so
// the re-entrant case is a Windows one, but the gate is the same code on both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { createSecondInstanceGate } = require(path.join(repoRoot, 'dist-electron/electron/utils/secondInstanceGate.js'));
const mainSource = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');

function harness() {
  const queue = [];
  const state = { instance: null, shows: 0, constructed: 0 };
  const errors = [];
  const gate = createSecondInstanceGate({
    peek: () => state.instance,
    defer: (fn) => queue.push(fn),
    onError: (err) => errors.push(err),
  });
  const runQueue = () => { while (queue.length) queue.shift()(); };
  const makeInstance = () => {
    state.constructed++;
    state.instance = { centerAndShowWindow: () => { state.shows++; } };
  };
  return { gate, queue, state, errors, runQueue, makeInstance };
}

test('a second launch during construction neither builds nor shows anything until the window exists', () => {
  const h = harness();
  // Mid-constructor: AppState.instance is still null.
  h.gate.onSecondInstance();
  assert.equal(h.state.shows, 0, 'nothing runs inside the re-entrant call');
  assert.equal(h.queue.length, 1, 'the show is deferred to a fresh task');
  h.runQueue();
  assert.equal(h.state.constructed, 0, 'the gate never constructs');
  assert.equal(h.state.shows, 0);
  assert.equal(h.gate.isPending(), true, 'the request waits for start-up');

  // The constructor returns, start-up creates the window.
  h.makeInstance();
  h.runQueue();
  assert.equal(h.state.shows, 0, 'the app state alone is not enough: the window is not created yet');
  h.gate.onStartupWindowCreated();
  assert.equal(h.state.shows, 0, 'still deferred');
  h.runQueue();
  assert.equal(h.state.shows, 1, 'shown once start-up has created the window');
  assert.equal(h.gate.isPending(), false);
});

test('a second launch after start-up is shown once, from a fresh task', () => {
  const h = harness();
  h.makeInstance();
  h.gate.onStartupWindowCreated();
  h.runQueue();
  assert.equal(h.state.shows, 0, 'start-up alone shows nothing through the gate');

  h.gate.onSecondInstance();
  assert.equal(h.state.shows, 0, 'not shown inside the event');
  h.runQueue();
  assert.equal(h.state.shows, 1);
});

test('several launches before the window exists show it once', () => {
  const h = harness();
  h.gate.onSecondInstance();
  h.gate.onSecondInstance();
  h.gate.onSecondInstance();
  h.makeInstance();
  h.gate.onStartupWindowCreated();
  h.runQueue();
  assert.equal(h.state.shows, 1);
});

test('a show that throws is reported and leaves the gate usable', () => {
  const h = harness();
  let fail = true;
  h.state.instance = { centerAndShowWindow: () => { if (fail) throw new Error('window gone'); h.state.shows++; } };
  h.gate.onStartupWindowCreated();
  h.gate.onSecondInstance();
  h.runQueue();
  assert.equal(h.errors.length, 1);
  assert.match(String(h.errors[0]), /window gone/);
  fail = false;
  h.gate.onSecondInstance();
  h.runQueue();
  assert.equal(h.state.shows, 1);
});

test('start-up that never creates the window never shows (a failed launch stays quiet)', () => {
  const h = harness();
  h.gate.onSecondInstance();
  h.makeInstance();
  h.runQueue();
  assert.equal(h.state.shows, 0);
  assert.equal(h.gate.isPending(), true);
});

// ---- main.ts wiring (source checks: AppState cannot be built in a unit test) ----

function handlerBody(source, event) {
  const start = source.indexOf(`app.on('${event}'`);
  assert.ok(start >= 0, `main.ts registers '${event}'`);
  const end = source.indexOf('\n  });', start);
  assert.ok(end > start);
  return source.slice(start, end);
}

test("the 'second-instance' handler only calls the gate, never AppState.getInstance()", () => {
  const body = handlerBody(mainSource, 'second-instance');
  assert.doesNotMatch(body, /AppState\.getInstance\(/, 'BUG: building AppState from second-instance nests a second AppState on Windows');
  assert.match(body, /secondInstanceGate\.onSecondInstance\(\)/);
});

test('the gate peeks, defers with setImmediate, and is told when start-up created the window', () => {
  const gateDef = mainSource.slice(mainSource.indexOf('const secondInstanceGate = createSecondInstanceGate('));
  const def = gateDef.slice(0, gateDef.indexOf('});') + 3);
  assert.match(def, /peek: \(\) => AppState\.peekInstance\(\)/);
  assert.match(def, /setImmediate\(fn\)/);
  assert.doesNotMatch(def, /getInstance\(/);

  const created = mainSource.indexOf("logStartupPhase('create-window:complete'");
  const told = mainSource.indexOf('secondInstanceGate.onStartupWindowCreated()');
  assert.ok(created > 0 && told > created, 'onStartupWindowCreated() runs after the start-up window is created');
});

test('AppState.getInstance() refuses to nest a second construction', () => {
  const start = mainSource.indexOf('public static getInstance(): AppState {');
  assert.ok(start > 0);
  const body = mainSource.slice(start, mainSource.indexOf('\n  }\n', start));
  const guard = body.indexOf('if (AppState.constructing)');
  const set = body.indexOf('AppState.constructing = true');
  const construct = body.indexOf('new AppState()');
  const reset = body.indexOf('AppState.constructing = false');
  assert.ok(guard > 0 && set > guard && construct > set && reset > construct, 'guard, mark, construct, unmark (in finally)');
  assert.match(body, /throw new Error\(/);
  assert.match(body, /finally \{\s*AppState\.constructing = false/);
  assert.match(mainSource, /private static constructing = false/);
});
