// 2026-12-08 (Evin). A customer bought the $10 Heavy pack from the Profile
// Intelligence paywall, with their own AI key saved, and met the same paywall
// (Unlock Pro, the same pack) ~15 times over two days, then left a 1-star
// review. Their pack's Pro was paused: a pack includes Pro only while the AI
// model, Fast Response and speech-to-text all run on Natively API
// (packs/packProRule.ts), and Fast Response on Auto had picked their own key.
//
// Two changes, both pinned here:
//   1. The Profile Intelligence and Modes paywalls say why Pro is paused and
//      offer "Use Natively API" (license:resume-pack-pro), which moves ONLY
//      the AI model, Fast Response and speech-to-text, never the reranker or
//      embeddings (those re-index and do not pause Pro).
//   2. Fast Response on Auto picks nothing while the licence is a pack's and
//      the AI is on Natively API, so it cannot pause the pack's Pro.
//
// Platform: every module here is pure or reads settings through
// CredentialsManager / LicenseManager, which hide the macOS Keychain /
// Windows DPAPI difference. No process.platform branch is involved, so the
// same assertions hold on both; the physical paths (a live meeting's
// speech-to-text rebuild after the switch) still need both OSes by hand.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { packProBlock, packProCauses } from '../packs/packProRule.ts';
import { planPackSwitch } from '../packs/packNativelySwitch.ts';
import {
  packPauseReason, packPauseFailed, PACK_PAUSE_TITLE, PACK_PAUSE_BUTTON,
} from '../../../src/lib/packProPause.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');

const pack = { licenceProvider: 'natively_api', licencePlan: 'pack_heavy' };

describe('packProCauses: which setting pauses a pack\'s Pro', () => {
  const MODELS = ['natively', 'gemini-3.1-flash-lite', 'gpt-5', null];
  const FAST = [null, undefined, 'natively', 'groq', 'gemini', 'deepseek'];
  const STT = ['natively', 'soniox', 'deepgram', null];

  test('agrees with packProBlock on every combination: paused exactly when blocked', () => {
    for (const defaultModel of MODELS) for (const fastFamily of FAST) for (const sttProvider of STT) {
      const f = { ...pack, defaultModel, fastFamily, sttProvider };
      const label = JSON.stringify(f);
      assert.equal(packProCauses(f) === null, packProBlock(f) === null, label);
      const c = packProCauses(f);
      if (!c) continue;
      // 'ai' in packProBlock is the model OR Fast Response; 'stt' is speech-to-text.
      const block = packProBlock(f);
      assert.equal(c.stt, block === 'stt' || block === 'both', label);
      assert.equal(c.model || c.fast, block === 'ai' || block === 'both', label);
    }
  });

  test('tells the main model and Fast Response apart (both are "ai" in packProBlock)', () => {
    assert.deepEqual(packProCauses({ ...pack, defaultModel: 'natively', fastFamily: 'groq', sttProvider: 'natively' }), { model: false, fast: true, stt: false });
    assert.deepEqual(packProCauses({ ...pack, defaultModel: 'gpt-5', fastFamily: null, sttProvider: 'natively' }), { model: true, fast: false, stt: false });
    assert.deepEqual(packProCauses({ ...pack, defaultModel: 'gpt-5', fastFamily: 'gemini', sttProvider: 'soniox' }), { model: true, fast: true, stt: true });
  });

  test('only a pack licence: plans, lifetime and Dodo licences are never paused', () => {
    for (const plan of ['pro', 'max', 'ultra', 'unlimited', undefined]) {
      assert.equal(packProCauses({ licenceProvider: 'natively_api', licencePlan: plan, defaultModel: 'gpt-5', fastFamily: 'groq', sttProvider: 'soniox' }), null, String(plan));
    }
    assert.equal(packProCauses({ licenceProvider: 'dodo', licencePlan: 'pack_heavy', defaultModel: 'gpt-5', sttProvider: 'soniox' }), null);
  });
});

describe('the paywall\'s words', () => {
  test('Fast Response alone, the case that cost the 1-star review, is named as such', () => {
    assert.equal(packPauseReason({ model: false, fast: true, stt: false }),
      'Fast Response is answering with your own AI key, so Pro is paused.');
  });

  test('each cause and every mix reads as one plain sentence', () => {
    assert.equal(packPauseReason({ model: true, fast: false, stt: false }), 'Your AI model uses your own provider, so Pro is paused.');
    assert.equal(packPauseReason({ model: false, fast: false, stt: true }), 'Transcription uses your own provider, so Pro is paused.');
    assert.equal(packPauseReason({ model: true, fast: false, stt: true }), 'Your AI model and transcription use your own provider, so Pro is paused.');
    assert.equal(packPauseReason({ model: true, fast: true, stt: true }), 'Your AI model, Fast Response and transcription use your own provider, so Pro is paused.');
    assert.equal(packPauseReason({ model: false, fast: true, stt: true }), 'Fast Response and transcription use your own provider, so Pro is paused.');
  });

  test('an unknown cause gets a general sentence, never a wrong one', () => {
    for (const by of [null, undefined, { model: false, fast: false, stt: false }]) {
      assert.equal(packPauseReason(by), 'Part of your AI or transcription uses your own provider, so Pro is paused.');
    }
  });

  test('no sales words in the paused state: the customer already owns Pro', () => {
    for (const s of [PACK_PAUSE_TITLE, PACK_PAUSE_BUTTON, packPauseFailed(null), packPauseReason({ model: true, fast: true, stt: true })]) {
      assert.doesNotMatch(s, /unlock|upgrade|buy|\$/i, s);
    }
  });
});

describe('when the switch cannot run: where to change it by hand', () => {
  test('names the exact setting per cause; Fast Response is turned off, never "set to Natively API"', () => {
    // Natively API is not an option in the Background Model picker.
    assert.equal(packPauseFailed({ model: false, fast: true, stt: false }),
      'Could not switch it from here. In Settings, turn Fast Response Mode off in AI Providers.');
    assert.equal(packPauseFailed({ model: true, fast: false, stt: true }),
      'Could not switch it from here. In Settings, set the Active Model to Natively API in AI Providers and set transcription to Natively API in Audio.');
    for (const by of [null, { model: true, fast: true, stt: true }, { model: false, fast: true, stt: false }]) {
      assert.doesNotMatch(packPauseFailed(by), /Background Model/, JSON.stringify(by));
    }
  });
});

describe('"Use Natively API" moves only what a pack\'s Pro depends on', () => {
  const base = {
    licencePremium: true, licenceProvider: 'natively_api', licenceIsPack: true,
    keyId: 'k1', mainKeyId: 'k1',
    memory: { keyId: 'k1', pack: true, prev: {} }, // switched once already, at purchase
    savedModel: 'gpt-5', liveModel: 'gpt-5', sttProvider: 'soniox',
    rerankerProvider: 'cohere', embedding: { mode: 'manual', provider: 'openai' },
    documentsStayLocal: false, aiReady: true,
  };

  test('proOnly: the AI model and speech-to-text move, the reranker and embeddings stay', () => {
    const plan = planPackSwitch({ ...base, entered: true, proOnly: true });
    assert.equal(plan.kind, 'switch');
    assert.equal(plan.ai, true);
    assert.equal(plan.stt, true);
    assert.equal(plan.reranker, false, 'the reranker is not part of Pro');
    assert.equal(plan.embedding, false, 'moving embeddings re-indexes the user\'s files');
    // The user's own choices are still remembered, to put back when the pack ends.
    assert.equal(plan.prev.defaultModel, 'gpt-5');
    assert.equal(plan.prev.sttProvider, 'soniox');
  });

  test('without proOnly (a key entered by hand, the purchase switch): unchanged, everything moves', () => {
    const plan = planPackSwitch({ ...base, entered: true });
    assert.equal(plan.kind, 'switch');
    assert.equal(plan.reranker, true);
    assert.equal(plan.embedding, true);
  });

  test('the button works after the purchase switch: entered re-runs it for the same key', () => {
    assert.equal(planPackSwitch({ ...base }).kind, 'none', 'background run: done for this key already');
    assert.equal(planPackSwitch({ ...base, entered: true, proOnly: true }).kind, 'switch');
  });
});

describe('wiring (source): the handler, the preload and both paywalls', () => {
  const ipc = read('electron/ipcHandlers.ts');

  test('license:resume-pack-pro runs the pack switch with proOnly and re-reads the answer', () => {
    const at = ipc.indexOf("safeHandle('license:resume-pack-pro'");
    assert.ok(at > 0, 'handler registered');
    // Up to the next registration: the handler's own body has '});' inside it.
    const body = ipc.slice(at, ipc.indexOf('safeHandle(', at + 10));
    assert.match(body, /reconcilePackSwitchNow\(\{ entered: true, proOnly: true \}\)/);
    assert.match(body, /await packSwitchRun/, 'waits for the switch, including one already running');
    assert.match(body, /currentPackProBlock\(\)/, 'success is re-read, never assumed');
    // Not blocked is also true with no pack at all (it ended before the click):
    // success must mean Pro is on, or the panel would open without it.
    assert.match(body, /success: !block && isPremium/);
    assert.match(body, /license-status-changed/, 'every window hears Pro come back');
  });

  test('the switch runner carries proOnly, and a queued ask keeps it', () => {
    assert.match(ipc, /const proOnly = entered && !!opts\.proOnly;/);
    assert.match(ipc, /\n\s+proOnly,\n\s+\};/, 'passed into the switch facts');
    assert.match(ipc, /reconcilePackSwitchNow\(\{ entered: true, proOnly: again\.proOnly \}\)/);
  });

  test('license:get-details names the causes next to packProPaused', () => {
    const at = ipc.indexOf("safeHandle('license:get-details'");
    const body = ipc.slice(at, ipc.indexOf('});\n', at));
    assert.match(body, /packProPausedBy: currentPackProCauses\(\)/);
  });

  test('Fast Response Auto is told whether the licence is a pack', () => {
    assert.match(ipc, /LLMHelper\.setAutoFastPackCheck\(\(\) => licenceIsPack\(\)\)/);
  });

  test('preload exposes the button\'s call', () => {
    assert.match(read('electron/preload.ts'), /licenseResumePackPro: \(\) => ipcRenderer\.invoke\('license:resume-pack-pro'\)/);
  });

  const premiumModes = 'premium/src/ModesSettings.tsx';
  for (const [file, gate] of [['src/components/ProfileIntelligenceSettings.tsx', 'ProfileIntelligenceProGate'], [premiumModes, 'ModesProGate']]) {
    test(`${gate}: a paused pack sees the reason and "Use Natively API", not the plans`, { skip: !existsSync(path.join(root, file)) && 'premium not checked out' }, () => {
      const src = read(file);
      assert.match(src, /usePackProPause\(/, 'the panel reads the pause');
      assert.match(src, new RegExp(`<${gate}[^>]*packPause=\\{packPause\\}`), 'and hands it to the gate');
      assert.match(src, /packPauseReason\(paused\.by\)/);
      assert.match(src, /onClick=\{paused \? resumePack : unlockPro\}/);
      assert.match(src, /paused \? PACK_PAUSE_BUTTON : 'Unlock Pro'/);
      assert.match(src, /!paused &&/, '"I have a license" hidden: they have one');
    });
  }
});

// ── the real LLMHelper (built bundle; npm test builds it first) ─────────────
const bundle = path.resolve(root, 'dist-electron/electron/LLMHelper.js');
test('real LLMHelper: Fast Response Auto stays off the user\'s own keys while a pack holds Pro', { skip: !existsSync(bundle) && 'build:electron not run' }, () => {
  process.env.CODEX_HOME ||= mkdtempSync(path.join(os.tmpdir(), 'natively-codex-home-'));
  const require = createRequire(import.meta.url);
  const electronPath = require.resolve('electron');
  require.cache[electronPath] ||= {
    id: electronPath, filename: electronPath, loaded: true,
    exports: {
      app: { isReady: () => true, getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
      safeStorage: { isEncryptionAvailable: () => false },
    },
  };
  const { LLMHelper } = require(bundle);
  const helper = ({ pick = null, active = 'natively' } = {}) => {
    const h = Object.create(LLMHelper.prototype);
    h.groqFastTextMode = true;
    h.isLocalOnlyMode = false;
    h.useOllama = false;
    h.currentModelId = active;
    h._groqLocalDisabled = false;
    Object.defineProperty(h, 'fastModelId', { get: () => pick });
    for (const k of ['openaiClient', 'claudeClient', 'deepseekClient', 'groqClient', 'client',
      'openrouterClient', 'litellmClient', 'nvidiaNimClient', 'ninerouterClient']) h[k] = {};
    h.hasFluxionCredential = () => true;
    h.isCodexAvailable = () => true;
    h.codexCliConfig = { model: 'gpt-5.5' };
    return h;
  };
  try {
    // No check set (as before this change, and every non-pack licence): Auto
    // picks the user's own fastest key.
    LLMHelper.setAutoFastPackCheck(null);
    const before = helper().fastResponseFamilyNow();
    assert.ok(before && before !== 'natively', `Auto picked ${before}`);
    LLMHelper.setAutoFastPackCheck(() => false);
    assert.equal(helper().fastResponseFamilyNow(), before, 'not a pack: unchanged');

    // A pack licence with the AI on Natively API: Auto picks nothing, so the
    // Active Model (Natively API) answers and the pack rule sees no other provider.
    LLMHelper.setAutoFastPackCheck(() => true);
    const h = helper();
    assert.equal(h.fastResponseFamilyNow(), null);
    assert.equal(packProBlock({ ...pack, defaultModel: h.getCurrentModelId(), fastFamily: h.fastResponseFamilyNow(), sttProvider: 'natively' }), null,
      'the pack keeps Pro with Fast Response on');

    // The Active Model on the user's own provider: Pro is paused by the model
    // anyway, and Auto is left as it was (it does not spend the pack on fast turns).
    LLMHelper.setAutoFastPackCheck(null);
    const ownActiveBefore = helper({ active: 'gemini-3.8-flash' }).fastResponseFamilyNow();
    LLMHelper.setAutoFastPackCheck(() => true);
    assert.equal(helper({ active: 'gemini-3.8-flash' }).fastResponseFamilyNow(), ownActiveBefore);

    // An explicit Background Model pick is the user's choice: still answers,
    // and the paywall names Fast Response as the cause.
    const picked = helper({ pick: 'gpt-5.4-mini' }).fastResponseFamilyNow();
    assert.ok(picked && picked !== 'natively', `explicit pick answered on ${picked}`);
    assert.deepEqual(packProCauses({ ...pack, defaultModel: 'natively', fastFamily: picked, sttProvider: 'natively' }), { model: false, fast: true, stt: false });

    // Not only what is reported: no fast stream is opened, so the Active Model
    // (Natively API) answers the turn.
    assert.equal(LLMHelper.prototype.openFastModelStream.call(helper(), 'USER', undefined, 'BASE', undefined, false), null);
    LLMHelper.setAutoFastPackCheck(null);
    assert.notEqual(LLMHelper.prototype.openFastModelStream.call(helper(), 'USER', undefined, 'BASE', undefined, false), null,
      'without a pack the same helper opens a fast stream (the test can tell the difference)');

    // A check that throws reads as "not a pack": Auto as before.
    LLMHelper.setAutoFastPackCheck(() => { throw new Error('licence unreadable'); });
    assert.equal(helper().fastResponseFamilyNow(), before);
  } finally {
    LLMHelper.setAutoFastPackCheck(null);
  }
});
