// No card opens while the launcher is still landing (2026-12-28).
//
// The scheduler's "4 s on the home screen" count from the moment the page is up,
// under the splash. On most starts the landing is over by then (3.5 s). On the
// first start on a computer the logo rests until the launcher is drawn (6 s), and
// the sale card began to draw itself and poured out in the middle of the landing:
// the entrance stood still for 117 ms, and two movements ran over each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tl from '../startup/splashTimeline.ts';

const app = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../App.tsx'), 'utf8');
const effectWith = (needle) => {
  const at = app.indexOf(needle);
  assert.notEqual(at, -1, needle);
  const from = app.lastIndexOf('useEffect(() => {', at);
  return app.slice(from, app.indexOf(']);', app.indexOf('  }, [', at)) + 3);
};

test('the landing is over when the timeline says so, for both entrances', () => {
  const { delay, duration } = tl.launcherLanding();
  assert.equal(tl.landingEndsMs(true), delay + duration);
  assert.equal(tl.landingEndsMs(false), tl.LAUNCHER_FADE_UP_MS);
  // the fade-up App plays is the one this counts
  assert.match(app, /duration: LAUNCHER_FADE_UP_MS, easing: 'cubic-bezier\(0\.19, 1, 0\.22, 1\)'/);
});

test('home counts as landed from the moment the entrance has ended, by a timer', () => {
  const effect = effectWith('setHomeLanded(true)');
  // a covered window gets no frames and may never finish an animation: a timer
  assert.match(effect, /if \(shownScreen !== 'main'\) return;/);
  assert.match(effect, /setTimeout\(\(\) => setHomeLanded\(true\), landingEndsMs\(launcherLands\)\)/);
  assert.match(effect, /clearTimeout/);
});

test('the card scheduler starts after the landing, with a moment to see the launcher', () => {
  const effect = effectWith('orch.start([...STAGES, QUIET_WINDOW_STAGE])');
  assert.match(effect, /if \(!homeLanded\) return;/);
  assert.match(effect, /setTimeout\([^]*orch\.start\([^]*HOME_REST_MS\)/);
  assert.match(effect, /homeLanded\]\);$/);
  // not later than before on an ordinary start: page up at 0.35 s + 4 s
  const ordinary = 350 + 4000, landed = tl.SPLASH_DISMISS_MS + 430 + tl.landingEndsMs(true);
  const rest = +app.match(/const HOME_REST_MS = (\d+);/)[1];
  assert.ok(rest >= 600, 'the launcher is seen at rest first');
  assert.ok(landed + rest <= ordinary + 150, `${landed + rest} ms`);
});

test('nor do the cards that open on their own', () => {
  assert.match(app, /const isAppReady = homeLanded && /);
  assert.match(app, /const updateCardMayOpen = homeLanded && /);
  assert.match(effectWith('setShowHindsightBanner(true)'), /if \(!homeLanded\) return;/);
});
