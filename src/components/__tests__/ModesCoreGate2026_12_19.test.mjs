// A build without premium/ shows the Modes paywall pointing to the official
// build on heynatively.com, instead of an empty Modes Manager panel.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('the Modes stub uses the premium panel when it is in the build, the core gate otherwise', () => {
  const stub = read('src/components/settings/ModesSettings.tsx');
  assert.match(stub, /MODES_SETTINGS_AVAILABLE \? PremiumModesSettings : ModesCoreGate/);
  const loader = read('src/premium/index.tsx');
  assert.match(loader, /export const MODES_SETTINGS_AVAILABLE = Object\.keys\(_modesSettings\)\.length > 0;/);
});

test('the core gate sends people to the official build, never to plans or a license', () => {
  const gate = read('src/components/settings/ModesCoreGate.tsx');
  assert.match(read('src/lib/officialBuild.ts'), /OFFICIAL_BUILD_URL = 'https:\/\/heynatively\.com'/);
  assert.match(gate, /openOfficialBuild\('modes_core_build'\)/);
  assert.match(gate, /download the official build at heynatively\.com/);
  // A license or plan cannot unlock code that is not in this build.
  assert.doesNotMatch(gate, /<UnlockProPlans|onOpenNativelyAPI|className="pig-text-btn"/);
  // Public code only: nothing from the private submodule.
  assert.doesNotMatch(gate, /from ['"][^'"]*premium/);
});

test('Profile Intelligence shows its gate with the official build, not plans, when premium/ is missing', () => {
  const pi = read('src/components/ProfileIntelligenceSettings.tsx');
  assert.match(read('src/premium/index.tsx'), /export const PROFILE_INTELLIGENCE_AVAILABLE = Object\.keys\(_profileVis\)\.length > 0;/);
  // Before the licence decides anything: no licence can serve code that is not in the build.
  const core = pi.indexOf('if (!PROFILE_INTELLIGENCE_AVAILABLE)');
  assert.ok(core > 0, 'the core-build check is in the panel');
  // Right before the panel's licence gate, not after it.
  assert.match(pi.slice(core, core + 500), /if \(!hasProfileAccess\) \{\n\s*\/\/ Busy, not empty/);
  assert.match(pi.slice(core, core + 200), /<ProfileIntelligenceProGate onClose=\{onClose\} coreBuild \/>/);
  assert.match(pi, /Profile Intelligence is not included in this build\./);
  assert.match(pi, /To unlock it, download the official build at heynatively\.com\./);
  assert.match(pi, /openOfficialBuild\('profile_intelligence_core_build'\)/);
  // The license link is hidden in the core variant.
  assert.match(pi, /onOpenNativelyAPI && !paused && !coreBuild &&/);
});

test('Plans & Billing and Connectors say an unofficial build cannot activate Pro', () => {
  assert.match(read('src/premium/index.tsx'), /export const PREMIUM_IN_BUILD = PROFILE_INTELLIGENCE_AVAILABLE \|\| Object\.keys\(_modesSettings\)\.length > 0;/);
  const card = read('src/components/settings/UnofficialBuildCard.tsx');
  assert.match(card, /This is an unofficial build/);
  assert.match(card, /Pro features can't be activated in it\. To use them, download the official build at heynatively\.com\./);
  assert.match(card, /openOfficialBuild\(surface\)/);
  assert.match(read('src/components/settings/PlansSettings.tsx'), /\{!PREMIUM_IN_BUILD && <UnofficialBuildCard surface="plans_core_build" \/>\}/);
  // The Connectors Pro card (top of the list and of each connector page) turns into it.
  assert.match(read('src/components/settings/connectors/ProCard.tsx'), /if \(!PREMIUM_IN_BUILD\) return <UnofficialBuildCard className=\{className\} surface="connectors_core_build" \/>;/);
});
