// An unofficial build (no premium/, built from the public repository alone)
// cannot unlock Pro by any licence, trial or plan. Evin 2026-12-19: every
// refusal and offer there points to the official build at heynatively.com.
// See also src/components/__tests__/ModesCoreGate2026_12_19.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('the bundle says whether premium/ was in it, and only "1" means an unofficial build', async () => {
  assert.match(read('scripts/build-electron.js'), /'process\.env\.NATIVELY_CORE_ONLY_BUILD': JSON\.stringify\(CORE_ONLY \? '1' : '0'\)/);
  const { isCoreOnlyBuild, UNOFFICIAL_BUILD_MESSAGE } = await import('../coreBuild.ts');
  const before = process.env.NATIVELY_CORE_ONLY_BUILD;
  try {
    delete process.env.NATIVELY_CORE_ONLY_BUILD;
    assert.equal(isCoreOnlyBuild(), false, 'unbundled (tests) reads as a normal build');
    process.env.NATIVELY_CORE_ONLY_BUILD = '0';
    assert.equal(isCoreOnlyBuild(), false);
    process.env.NATIVELY_CORE_ONLY_BUILD = '1';
    assert.equal(isCoreOnlyBuild(), true);
  } finally {
    if (before === undefined) delete process.env.NATIVELY_CORE_ONLY_BUILD; else process.env.NATIVELY_CORE_ONLY_BUILD = before;
  }
  assert.match(UNOFFICIAL_BUILD_MESSAGE, /unofficial build/);
  assert.match(UNOFFICIAL_BUILD_MESSAGE, /download the official build at heynatively\.com/);
  assert.doesNotMatch(UNOFFICIAL_BUILD_MESSAGE, /licen[cs]e|trial|Plans & Billing|Upgrade/i);
});

test('main-process refusals use the unofficial-build words in such a build', () => {
  assert.match(read('electron/services/proGate.ts'), /const words = isCoreOnlyBuild\(\) \? UNOFFICIAL_BUILD_MESSAGE : message;/);
  const access = read('electron/services/outputs/connectorAccess.ts');
  assert.match(access, /const REFUSAL_MESSAGE = isCoreOnlyBuild\(\) \? UNOFFICIAL_BUILD_MESSAGE : CONNECTORS_PRO_MESSAGE;/);
  assert.match(access, /kind: 'pro_required', message: REFUSAL_MESSAGE/);
  assert.match(access, /CONNECTORS_PRO_HTTP = Object\.freeze\(\{ status: 403, code: 'pro_required', message: isCoreOnlyBuild\(\) \? UNOFFICIAL_BUILD_MESSAGE :/);
  assert.match(read('electron/services/outputs/httpRequest.ts'), /case 'pro_required': return isCoreOnlyBuild\(\)\n\s*\? UNOFFICIAL_BUILD_MESSAGE/);
});

test('the share menu and the MCP row say so instead of "upgrade"', () => {
  const share = read('src/components/meeting/ShareMenu.tsx');
  assert.match(share, /showMessage\(PREMIUM_IN_BUILD\n/);
  assert.match(share, /isn't available in this unofficial build\. Download the official build at heynatively\.com\./);
  assert.match(read('src/components/settings/connectors/McpCard.tsx'), /\(!PREMIUM_IN_BUILD\n\s*\? t\('Not available in this unofficial build\.'\)/);
});

test('the onboarding plans card is not offered in an unofficial build', async () => {
  const { STAGES } = await import('../../../src/lib/onboarding/stageCatalog.ts');
  const { DEFAULT_USER_STATE } = await import('../../../src/lib/onboarding/orchestrator.ts');
  assert.equal(DEFAULT_USER_STATE.premiumInBuild, true, 'a normal build unless App says otherwise');
  const plans = STAGES.find((s) => s.id === 'plans');
  const official = { ...DEFAULT_USER_STATE, isPremium: false, hasNativelyKey: false };
  const ctx = (userState) => ({ userState });
  assert.equal(plans.customPredicate(ctx({ ...official, premiumInBuild: false })), false);
  // The same person in an official build still gets it (when the audience rules allow).
  assert.match(String(plans.customPredicate), /s\.premiumInBuild && promoAudience\(s\)/);
  assert.match(read('src/App.tsx'), /premiumInBuild: PREMIUM_IN_BUILD,/);
});
