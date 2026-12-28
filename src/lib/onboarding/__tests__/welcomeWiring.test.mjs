// App.tsx wiring for the first-launch welcome (source-level: App needs a DOM
// and the Electron bridge). The gate itself is welcomeGate.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = fs.readFileSync(path.resolve(here, '../../../App.tsx'), 'utf8');

test('the splash holds until the welcome decision lands', () => {
  // no screen is even mounted behind the splash before it, and the splash leaves only for one that is
  assert.match(app, /const screen = showStartup \|\| showWelcome === null \? 'splash' : showWelcome \? 'welcome' : 'main';/);
  assert.match(app, /if \(screen === 'splash'\) return;[^]{0,300}?const show = \(\) => setDrawnScreen\(screen\);/);
  assert.match(app, /const shownScreen = drawnScreen;/);
});

test('a hung flag read is bounded and decided from the local mirrors', () => {
  assert.match(app, /WELCOME_DECIDE_TIMEOUT_MS = 4000/);
  assert.match(app, /setShowWelcome\(prev => prev \?\? shouldShowWelcome\(null, readWelcomeLocal\(\)\)\)/);
});

test('nothing onboarding-related starts under the welcome', () => {
  assert.match(app, /showWelcome === false && !isSettingsOpen/, 'isAppReady must wait for the welcome');
  assert.match(app, /!isolateOnboarding && showWelcome === false/, 'the toaster orchestrator must not mount under it');
  assert.match(app, /if \(!homeLanded\) return;[^\n]*\n\s*const t = setTimeout\(\(\) => setShowHindsightBanner\(true\), 3000\);/, 'the Hindsight banner must not schedule under it');
  // the launcher has landed only when it is the screen that is up
  assert.equal(app.split('setHomeLanded(true)').length, 2);
  assert.match(app, /if \(shownScreen !== 'main'\) return;\s*const t = setTimeout\(\(\) => setHomeLanded\(true\)/);
});

test('the welcome drawn behind the splash is no showing: nothing is counted, focused or clicked', () => {
  assert.match(app, /className="absolute inset-0" aria-hidden="true" inert>\s*<MotionConfig skipAnimations><WelcomeFlow drawOnly onDone=\{\(\) => \{\}\} \/><\/MotionConfig>/);
  const flow = fs.readFileSync(path.resolve(here, '../../../components/onboarding/WelcomeFlow.tsx'), 'utf8');
  assert.match(flow, /if \(!drawOnly\) stageEvent\('welcome', 'shown'\);/);
});

test('the launcher is drawn under the finished tour, which lies over it and takes no second click', () => {
  // As an h-full block the leaving tour pushed the launcher a window-height down until it was gone.
  const welcome = app.slice(app.indexOf("shownScreen === 'welcome' && ("), app.indexOf('<WelcomeFlow onDone={finishWelcome} />'));
  assert.match(welcome, /className="absolute inset-0 z-\[90\]"/);
  assert.match(welcome, /inert=\{screen === 'main'\}/);
  // See-through and smaller, as it leaves, it is drawn by other programs than at rest: it
  // waits in that state, or they are built as it goes (7 missed frames, twice).
  assert.match(welcome, /animate=\{\{ \.\.\.\(screen === 'main' \? LOGO_READY : \{ opacity: 1, scale: 1 \}\), transition:/);
});

test('the welcome is marked seen in both stores only when the tour ends', () => {
  const i = app.indexOf('const finishWelcome = useCallback');
  assert.notEqual(i, -1);
  const body = app.slice(i, i + 400);
  assert.ok(body.includes("localStorage.setItem(WELCOME_SEEN_KEY, '1')"));
  assert.ok(body.includes("onboardingSetFlag?.('seenStartup', true)"));
  assert.match(app, /<WelcomeFlow onDone=\{finishWelcome\} \/>/);
});
