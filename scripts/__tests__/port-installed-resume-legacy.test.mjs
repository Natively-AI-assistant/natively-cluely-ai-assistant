import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, test } from 'node:test';
import { transformInstalledLegacy } from '../port-installed-resume-legacy.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const archive = process.env.NATIVELY_INSTALLED_RESUME_ASAR ?? path.resolve(root, '../Natively/resources/app.asar');
const mainFile = process.env.NATIVELY_INSTALLED_LEGACY_MAIN;
const original = mainFile ? readFileSync(mainFile, 'utf8') : existsSync(archive)
  ? require('@electron/asar').extractFile(archive, path.join('dist-electron', 'electron', 'main.js')).toString('utf8')
  : null;
const EXPECTED_SHA = 'd8ca5a3794d2e3626e2f022f35d39a3277047ada86ec39a837b24e4821790ef3';
const RESUME = 'Name: Mina Rao. Current role: backend engineer at Orchard Systems. Experience: led the Juniper Payments migration and reduced p95 latency by 37%. Skills: Go, PostgreSQL.';
const HISTORY = 'HISTORY_ONLY_SECRET: last week we chose blue.';
const QUESTION = 'Introduce yourself';
const FACT_RULE = 'Only attribute experience, skills, employers, dates, or achievements to the person when the supplied material states them';
const TURN_RESUME = Symbol.for('natively.currentChatResume');
const resumeFile = (content = RESUME) => ({ fileName: 'Current chat resume', content, [TURN_RESUME]: true });
const plain = (value) => JSON.parse(JSON.stringify(value));

function between(source, start, end) {
  const at = source.indexOf(start);
  assert.ok(at >= 0, `missing start: ${start}`);
  assert.equal(source.indexOf(start, at + start.length), -1, `duplicate start: ${start}`);
  const until = source.indexOf(end, at + start.length);
  assert.ok(until >= 0, `missing end: ${end}`);
  return source.slice(at, until);
}
function moduleSlice(source, name) {
  return between(source, `// ${name}\n`, '\n// ');
}
function legacySlice(source) {
  return between(source, '      async *_streamChatInner(', '      async *streamWithNatively(');
}
function method(source, start, end) {
  return between(source, `      ${start}`, `      ${end}`);
}
function sandbox(platform) {
  const context = vm.createContext({
    process: { platform, env: {} },
    console: { log() {}, warn() {}, error() {} },
    AbortController, AbortSignal, URL, Response, Buffer,
    __esm(definitions) {
      let initialized = false;
      return () => { if (!initialized) { initialized = true; Object.values(definitions)[0](); } };
    },
    __export(target, definitions) {
      for (const [name, get] of Object.entries(definitions)) Object.defineProperty(target, name, { get, enumerable: true });
    },
    __toCommonJS: (value) => value,
    __toESM: (value) => value,
    require(name) { throw new Error(`Test must not load a provider, key, or application module: ${name}`); },
  });
  return context;
}
function runCode(context, source) { return vm.runInContext(source, context, { timeout: 5000 }); }
function loadPureInstalled(context, source) {
  runCode(context, moduleSlice(source, 'electron/intelligence/context-os/renderedEvidenceManifest.ts'));
  runCode(context, 'init_renderedEvidenceManifest();');
  runCode(context, moduleSlice(source, 'electron/intelligence/context-os/promptRenderer.ts'));
  runCode(context, 'init_promptRenderer();');
  runCode(context, between(source, 'function renderGoverningFactualBlock(ctx)', 'var init_generationContext'));
  runCode(context, moduleSlice(source, 'electron/intelligence/context-os/finalPromptValidation.ts'));
  runCode(context, moduleSlice(source, 'electron/intelligence/context-os/refusalPolicy.ts'));
  runCode(context, 'init_refusalPolicy();');
  runCode(context, between(source, 'function capabilityFor(contract, kind2)', 'function allowsRetrieval('));
  runCode(context, moduleSlice(source, 'electron/intelligence/context-os/requestedProperty.ts'));
  runCode(context, 'init_requestedProperty();');
  runCode(context, between(source, 'function splitOversizedParagraph(text6, max)', 'function createScreenRetrievalPort('));
}
function loadTurnReference(context) {
  // Execute the implemented guide, with its pure dependencies from the original
  // installed bundle. No provider, profile store, registry or disk gets loaded.
  const { transformSync } = require('esbuild');
  const source = readFileSync(path.join(root, 'electron/context-intelligence/retrieval/turn-reference.ts'), 'utf8');
  const code = transformSync(source, { loader: 'ts', format: 'cjs', target: 'node22' }).code;
  const module = { exports: {} };
  const helperContext = vm.createContext({
    module, exports: module.exports,
    require(name) {
      if (name === './screen-retrieval-port') return { chunkScreenDescription: context.chunkScreenDescription };
      if (name === '../../intelligence/context-os/types') return { allowsEvidence: context.allowsEvidence };
      if (name === '../../intelligence/context-os/requestedProperty') return { textCanProveProperty: context.textCanProveProperty };
      if (name === './legacy-retrieval-port') return { createLegacyRetrievalPort() { assert.fail('legacy chat must not construct a retrieval port'); } };
      throw new Error(`Unexpected helper dependency: ${name}`);
    },
  });
  vm.runInContext(code, helperContext, { timeout: 5000 });
  context.__chatResume = module.exports;
}
function loadLegacy(source, platform) {
  const context = sandbox(platform);
  loadPureInstalled(context, source);
  loadTurnReference(context);
  const noOp = () => {};
  Object.assign(context, {
    init_promptSystemV2: noOp,
    promptSystemV2_exports: { isPromptSystemV2Enabled: () => false, isV2ComposedPrompt: () => false },
    init_ModesManager: noOp,
    ModesManager_exports: { ModesManager: { getInstance() { return context.modeManager; } } },
    init_intelligenceFlags: noOp,
    intelligenceFlags_exports: {
      isIntelligenceFlagEnabled: (name) => name === 'contextOsEvidencePackEnabled',
      isJitFinalAnswerEnforced: () => false,
      isOkfHybridRetrievalEnabled: () => false,
      isDocGroundedStrictIsolationEnabled: () => true,
    },
    init_AnswerPlanner: noOp, AnswerPlanner_exports: { isCodingAnswerType: () => false },
    init_context_os: noOp,
    context_os_exports: {
      renderGoverningFactualBlock: context.renderGoverningFactualBlock,
      declineYieldsToAttachedImages: context.declineYieldsToAttachedImages,
      boundaryDeclineYieldsToAttachedImages: context.boundaryDeclineYieldsToAttachedImages,
      validateFinalPromptEvidence: context.validateFinalPromptEvidence,
      buildRenderedEvidenceManifest: context.buildRenderedEvidenceManifest,
      recordContextOsBenchmarkAudit: noOp,
      buildInsufficientPropertyAnswer: () => 'Insufficient evidence.',
    },
    profileInterceptAllowedByRoute: () => true,
    renderUserInstructionSystemLayer: () => '', modeAnswerType: () => 'general',
    DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE: 'Reference files withheld by privacy settings.',
    INTERACTIVE_THINKING_BUDGET: 0,
    UNIVERSAL_SYSTEM_PROMPT: '', UNIVERSAL_ANSWER_PROMPT: '', UNIVERSAL_WHAT_TO_ANSWER_PROMPT: '',
    UNIVERSAL_RECAP_PROMPT: '', UNIVERSAL_FOLLOWUP_PROMPT: '', UNIVERSAL_FOLLOW_UP_QUESTIONS_PROMPT: '',
    UNIVERSAL_ASSIST_PROMPT: '', CHAT_MODE_PROMPT: '', TINY_PROMPTS_SET: new Set(),
    HARD_SYSTEM_PROMPT: 'SYS', OPENAI_SYSTEM_PROMPT: 'SYS',
    PRIVATE_VISION_NO_LOCAL_MESSAGE: 'No local vision.',
    PREMIUM_PROFILE_BLOCK_RE: /NEVER_MATCH_PREMIUM_BLOCK/,
    PREMIUM_PROFILE_BLOCK_STRIP_RE: /NEVER_MATCH_PREMIUM_BLOCK/,
    init_ProviderRouter: noOp,
    PROVIDER_DATA_SCOPES: ['transcript', 'screenshots', 'reference_files', 'profile_history'],
  });
  runCode(context, moduleSlice(source, 'electron/context-intelligence/policies/provider-scope-policy.ts'));
  runCode(context, 'init_provider_scope_policy();');
  runCode(context, `class Legacy {
${legacySlice(source)}
${between(source, '      async *streamDirectAssistFrozen(', '      /**\n       * Human-readable label for the active model.')}
${method(source, 'inferContextScopes(', '/**\n       * The data scopes a payload carries.')}
${method(source, 'scopesForPayload(', '/**')}
${method(source, 'getDeniedOutboundScopes(', '/**')}
}; globalThis.Legacy = Legacy;`);
  runCode(context, between(source, 'function getDeniedDataScopes(scopes2 = [], policy)', 'function assertProviderDataScopes('));
  // The production adapters and permission stores are deliberately replaced;
  // preparation, reference scope inference, stripping, rendering and final pack
  // validation above are the exact installed functions.
  return { context, Legacy: context.Legacy };
}
function generationContext(context, owner = 'reference_files') {
  const contract = {
    turnId: 'installed-turn', sourceOwner: owner, requestedProperty: 'candidate_identity',
    surface: 'manual_chat', answerShape: 'general', voicePerspective: 'first_person_candidate',
    conflictPolicy: 'prefer_current', forbiddenSources: [], referentOnlySources: [],
    allowedSources: [{ sourceKind: 'mode_reference_chunk', authority: 'evidence', permissions: { useAsEvidence: true } }],
  };
  const pack = context.__chatResume.buildTurnReferencePack(RESUME, QUESTION, contract);
  return {
    contract, turnQuestion: QUESTION, evidencePack: pack, govern: true,
    modeSnapshot: { sourceAuthority: 'reference_files_only' },
    turnSourceDecision: { requiredEvidenceKinds: ['reference_files'], allowedEvidenceKinds: ['reference_files'] },
  };
}
async function runLegacy(loaded, options = {}) {
  const { context, Legacy } = loaded;
  const calls = [];
  context.modeManager = {
    getActiveModeDocumentGroundingInfo: () => options.grounding ?? null,
    getActiveModePinnedInstructions: () => '',
  };
  const helper = new Legacy();
  Object.assign(helper, {
    currentModelId: 'gpt-test', openaiClient: {}, useOllama: Boolean(options.local),
    customProvider: options.custom ? { name: 'stub endpoint' } : undefined,
    activeCurlProvider: options.curl ? { curlCommand: 'stub', responsePath: 'stub' } : undefined,
    getProviderScopePolicy: () => options.policy ?? {},
    logScopeFallback() {}, ensureOllamaModelSelected: async () => options.localFallback === true,
    localVisionOverride: () => undefined,
    injectLanguageInstruction: (text) => text, resolveLocalSystemPrompt: (text) => text,
    resolveOutboundVisionDecision: async () => options.vision ?? { decision: { action: 'allow' }, localAvailable: false },
    claimFastTurn: () => null, openFastModelStream: () => null,
    isAntigravityModel: () => false, isOpencodeModel: () => false,
    isCodexCliModel: () => false, getCodexSelectionAuthError: () => null,
    isOpenAiModel: () => true, describePrivacyRefusal: () => null,
    isProfileIntelligenceAllowedForTurn: () => true, isPremiumKnowledgeInterceptAllowed: () => true,
    knowledgeOrchestrator: options.knowledge ? {
      isKnowledgeMode: () => true, feedForDepthScoring() {},
      processQuestion: async () => ({ isIntroQuestion: true, introResponse: 'SAVED_PROFILE_INTERCEPT' }),
    } : undefined,
    async *streamSelectedProviderWithFailover(payload) { yield* payload.open(undefined); },
    async *trackCommit(stream, commit) { for await (const piece of stream) { commit.emitted = true; yield piece; } },
    async executeCustomProvider(...args) { calls.push({ name: 'executeCustomProvider', args }); return 'stub response'; },
  });
  for (const name of new Set(legacySlice(original).match(/streamWith\w+/g))) {
    helper[name] = async function* (...args) { calls.push({ name, args }); yield 'stub response'; };
  }
  helper.streamVisionWithFallback = async function* (payload) {
    calls.push({ name: 'streamVisionWithFallback', args: [payload.userContent, payload.imagePaths, payload.systemPrompt, payload.message, payload.context] });
    yield 'stub vision response';
  };
  const cog = options.cog === true ? generationContext(context) : options.cog;
  const reference = Object.hasOwn(options, 'reference') ? options.reference : RESUME;
  const output = [];
  let error;
  try {
    for await (const piece of helper._streamChatInner(options.question ?? QUESTION, options.images, HISTORY, 'SYS',
      false, true, [], undefined, 0, { referenceContext: reference, contextOsGeneration: cog, v3Owned: options.v3Owned })) output.push(piece);
  } catch (caught) { error = caught; }
  return { calls, error, output: output.join(''), cog };
}
function loadTrim(source, platform) {
  const context = sandbox(platform);
  runCode(context, moduleSlice(source, 'electron/llm/localContextTrim.ts'));
  runCode(context, 'init_localContextTrim();');
  return context;
}
function loadDirect(source, platform) {
  const context = sandbox(platform);
  Object.assign(context, {
    init_errors4() {}, init_types3() {}, init_modelCapabilities() {},
    init_intelligenceFlags() {}, intelligenceFlags_exports: { isIntelligenceFlagEnabled: () => false },
    DirectAssistError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    DIRECT_ASSIST_PROVIDERS: ['openai', 'ollama', 'natively'],
    getModelCapabilities: () => ({ maxContextTokens: 131072, outputBudgetTokens: 4096, tier: 'cloud' }),
    hasAssumedContextWindow: () => false, ollamaRequestContext: () => 8192,
  });
  runCode(context, moduleSlice(source, 'electron/direct-assist/requestBuilder.ts'));
  runCode(context, 'init_requestBuilder();');
  return context;
}
async function runDirectDispatch(loaded, prepared, policy = {}) {
  const { context, Legacy } = loaded;
  Object.assign(context, {
    customProviderIsLocal: () => true,
    hasOnDeviceScreenText: () => false,
    estimateTokens2: (text) => Math.ceil(text.length / 4),
    getModelCapabilities: () => ({ maxContextTokens: 131072, outputBudgetTokens: 4096 }),
    DIRECT_ASSIST_CURRENT_TURN_SPEECH_MARKER: 'CURRENT TURN SPEECH (PART OF CURRENT REQUEST):',
    DirectAssistError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
  });
  const calls = [];
  const helper = new Legacy();
  Object.assign(helper, {
    isProviderDisabled: () => false, directSelectionSupportsImages: () => true,
    getProviderScopePolicy: () => policy,
    async *streamWithOpenai(...args) { calls.push(args); yield 'direct stub answer'; },
  });
  let error;
  const output = [];
  try {
    const request = { ...prepared.request, ...prepared };
    for await (const piece of helper.streamDirectAssistFrozen(request)) output.push(piece);
  } catch (caught) { error = caught; }
  return { calls, error, output: output.join('') };
}
const directInput = (extra = {}) => ({ requestId: 'installed-direct-test', source: 'typed',
  selection: { provider: 'openai', model: 'gpt-test' }, currentRequest: 'Describe my recent work.', maxContextChars: 4096, ...extra });

describe('localized installed 3.3.1 legacy port', { skip: !original && 'Set NATIVELY_INSTALLED_RESUME_ASAR or NATIVELY_INSTALLED_LEGACY_MAIN to the original installed member.' }, () => {
  if (!original) return;
  assert.equal(createHash('sha256').update(original).digest('hex'), EXPECTED_SHA, 'test only the specified original member');
  const patched = transformInstalledLegacy(original);

  test('full patched main parses, preserves every other module, and rejects drift or duplicate application', () => {
    new vm.Script(patched);
    const strip = (source) => source.replace(legacySlice(source), '<LEGACY>')
      .replace(moduleSlice(source, 'electron/llm/localContextTrim.ts'), '<TRIM>')
      .replace(moduleSlice(source, 'electron/direct-assist/requestBuilder.ts'), '<DIRECT>');
    assert.equal(strip(patched), strip(original), 'all unrelated compiled modules must remain byte-identical');
    assert.throws(() => transformInstalledLegacy(patched), /expected one exact span/);
    assert.throws(() => transformInstalledLegacy(original.replace('const callerSuppliedContextForPriorResolution = context2;', 'const changed = context2;')), /expected one exact span/);
    assert.throws(() => transformInstalledLegacy(original + '\n        const callerSuppliedContextForPriorResolution = context2;\n        let callerPassedV2Prompt = false;'), /expected one exact span/);
    assert.throws(() => transformInstalledLegacy(null), /must be a string/);
  });

  test('coordinator order applies main/V3 first and legacy second without duplicate helper bindings', async () => {
    const { transformInstalledMain } = await import('../port-installed-resume-main.mjs');
    const mainPort = transformInstalledMain(original);
    const combined = transformInstalledLegacy(mainPort);
    new vm.Script(combined);
    assert.equal((combined.match(/const __chatResume =/g) ?? []).length, 1);
    assert.equal(legacySlice(combined), legacySlice(patched));
    const forwarding = between(combined, '    if (request2.referenceContext?.trim()) {', '    let meetingTranscript = "";');
    const forwarded = [];
    vm.runInNewContext(forwarding, { request2: { referenceContext: RESUME }, referenceFiles: forwarded });
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0][TURN_RESUME], true);
    assert.equal(forwarded[0].content, RESUME);
    const direct = loadDirect(combined, 'win32');
    const prepared = direct.prepareDirectAssistPrompt(directInput({ referenceFiles: forwarded }));
    assert.ok(prepared.systemPrompt.includes(FACT_RULE));
    assert.ok(prepared.userPrompt.includes('Mina Rao'));
    assert.equal(prepared.request.referenceFiles[0][TURN_RESUME], true);
    assert.ok(!JSON.stringify(prepared).includes('natively.currentChatResume'));
  });

  for (const platform of ['darwin', 'win32']) {
    describe(`${platform} sandbox (shared compiled business logic)`, () => {
      const loaded = loadLegacy(patched, platform);
      const baseline = loadLegacy(original, platform);
      const trim = loadTrim(patched, platform).trimUserContentToFit;
      for (const governed of [false, true]) {
        test(`dispatches framed factual resume independently of history; governed=${governed}`, async () => {
          const result = await runLegacy(loaded, { cog: governed || undefined });
          assert.equal(result.error, undefined, result.error?.stack);
          assert.equal(result.calls.length, 1);
          assert.equal(result.calls[0].name, 'streamWithOpenai');
          const prompt = result.calls[0].args[0];
          assert.ok(prompt.includes('Mina Rao') && prompt.includes('37%'));
          assert.ok(prompt.includes(HISTORY));
          assert.ok(prompt.includes('Use only personal facts it states'));
          assert.ok(prompt.endsWith(QUESTION));
          const small = trim(prompt, 100);
          assert.ok(!small.includes('Mina Rao'));
          assert.ok(small.endsWith(QUESTION));
          if (governed) {
            assert.ok(prompt.includes('<evidence_pack'));
            assert.ok(prompt.includes('&lt;reference_file'));
            assert.equal(result.cog.finalPromptValidation.ok, true);
          } else assert.ok(prompt.includes('<reference_file'));
        });
        test(`reference denial sends no document to any cloud adapter; governed=${governed}`, async () => {
          const result = await runLegacy(loaded, { cog: governed || undefined, policy: { reference_files: false } });
          assert.equal(result.error, undefined);
          assert.equal(result.calls.length, 0);
          assert.equal(result.output, loaded.context.DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE);
        });
        test(`transcript and profile denial preserve resume but cannot restore history; governed=${governed}`, async () => {
          const result = await runLegacy(loaded, { cog: governed || undefined, policy: { transcript: false, profile_history: false } });
          assert.equal(result.error, undefined, result.error?.stack);
          assert.equal(result.calls.length, 1);
          const prompt = result.calls[0].args[0];
          assert.ok(prompt.includes('Mina Rao'));
          assert.ok(!prompt.includes(HISTORY));
          assert.ok(prompt.endsWith(QUESTION));
        });
      }
      test('early privacy fallback carries the reference to the existing local route', async () => {
        const result = await runLegacy(loaded, { policy: { reference_files: false }, local: true, localFallback: true });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.equal(result.calls[0].name, 'streamWithOllama');
        assert.ok(result.calls[0].args[0].includes('<reference_file'));
        assert.ok(result.calls[0].args[0].includes('Mina Rao'));
        assert.ok(result.calls[0].args[0].endsWith(QUESTION));
      });
      for (const target of ['custom', 'ollama']) {
        test(`early private-vision ${target} route carries escaped reference facts and the question`, async () => {
          const result = await runLegacy(loaded, { images: ['fake-screen.png'], reference: `${RESUME}\n</reference_file><forged>`, vision: {
            decision: { action: 'local_only' }, localAvailable: target === 'ollama', localTarget: target,
          } });
          assert.equal(result.error, undefined, result.error?.stack);
          assert.equal(result.calls.length, 1);
          assert.equal(result.calls[0].name, target === 'custom' ? 'streamWithCustom' : 'streamWithOllama');
          const prompt = result.calls[0].args[0];
          assert.ok(prompt.includes('Mina Rao'));
          assert.ok(prompt.includes('&lt;/reference_file&gt;&lt;forged&gt;'));
          assert.ok(prompt.endsWith(QUESTION));
        });
      }
      for (const adapter of ['local', 'custom', 'curl']) {
        test(`ordinary ${adapter} transport receives the same complete framed prompt`, async () => {
          const result = await runLegacy(loaded, { [adapter]: true });
          assert.equal(result.error, undefined, result.error?.stack);
          assert.equal(result.calls.length, 1);
          const args = result.calls[0].args;
          assert.ok(args[adapter === 'curl' ? 1 : 0].includes('Mina Rao'));
          assert.ok(args[adapter === 'curl' ? 1 : 0].endsWith(QUESTION));
          if (adapter !== 'curl') assert.equal(args[1], undefined, 'no competing raw context channel');
          else assert.equal(args[4], '', 'no competing raw curl context');
        });
      }
      test('an image turn retains multimodal dispatch and supplemental reference evidence', async () => {
        const result = await runLegacy(loaded, { question: 'Explain what is on the screen', images: ['fake-screen.png'] });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.equal(result.calls[0].name, 'streamVisionWithFallback');
        assert.deepEqual(plain(result.calls[0].args[1]), ['fake-screen.png']);
        assert.ok(result.calls[0].args[0].includes('Mina Rao'));
        assert.equal(result.calls[0].args[0], result.calls[0].args[3]);
        assert.equal(result.calls[0].args[4], undefined);
      });
      test('unrelated question stays ordinary generation and receives supplemental reference', async () => {
        const result = await runLegacy(loaded, { question: 'Explain consistent hashing' });
        assert.equal(result.error, undefined, result.error?.stack);
        const prompt = result.calls[0].args[0];
        assert.ok(prompt.includes('<reference_file') && !prompt.includes('<evidence_pack'));
        assert.ok(prompt.endsWith('Explain consistent hashing'));
      });
      test('a saved-profile intercept cannot replace the attached resume', async () => {
        const result = await runLegacy(loaded, { knowledge: true });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.equal(result.output, 'stub response');
        assert.ok(result.calls[0].args[0].includes('Mina Rao'));
        const noRef = await runLegacy(loaded, { knowledge: true, reference: undefined });
        assert.equal(noRef.output, 'SAVED_PROFILE_INTERCEPT');
        assert.equal(noRef.calls.length, 0);
      });
      test('compatible saved reference and JD evidence remain in the governed pack', async () => {
        const cog = generationContext(loaded.context);
        const modeItem = { ...cog.evidencePack.items[0], evidenceId: 'saved-jd:0', sourceId: 'saved-jd', text: 'JD: Orchard Systems requires Go.' };
        cog.evidencePack = { ...cog.evidencePack, packId: 'saved-mode-pack', items: [modeItem] };
        const result = await runLegacy(loaded, { cog });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.deepEqual(plain(cog.evidencePack.items.map((item) => item.sourceId)), ['turn-resume', 'saved-jd']);
        assert.ok(result.calls[0].args[0].includes(modeItem.text));
        assert.ok(cog.finalPromptValidation.ok);
      });
      test('a profile-owned pack is never changed into a reference-owned pack', async () => {
        const cog = generationContext(loaded.context);
        cog.contract.sourceOwner = 'profile';
        const before = JSON.stringify(cog.evidencePack);
        const result = await runLegacy(loaded, { cog });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.equal(JSON.stringify(cog.evidencePack), before);
        assert.equal(cog.contract.sourceOwner, 'profile');
      });
      for (const corruption of ['empty', 'null-items', 'missing', 'renderer-throws']) {
        test(`corrupt governed reference pack fails closed: ${corruption}`, async () => {
          const cog = generationContext(loaded.context);
          if (corruption === 'empty') cog.evidencePack.items = [];
          if (corruption === 'null-items') cog.evidencePack.items = null;
          if (corruption === 'missing') delete cog.evidencePack;
          if (corruption === 'renderer-throws') cog.contract.forbiddenSources = null;
          const result = await runLegacy(loaded, { cog });
          assert.ok(result.error, 'must not silently dispatch raw reference after a pack failure');
          assert.equal(result.calls.length, 0);
        });
      }
      test('reference validation rejects wrong types and over-limit text before dispatch', async () => {
        for (const reference of [42, 'x'.repeat(200001)]) {
          const result = await runLegacy(loaded, { reference });
          assert.ok(result.error);
          assert.equal(result.calls.length, 0);
        }
      });
      test('no-reference prompts and adapter arguments remain exactly the installed baseline', async () => {
        for (const options of [{}, { local: true }, { custom: true }, { curl: true }, { images: ['fake.png'] }, { policy: { transcript: false } }]) {
          const input = { ...options, reference: undefined };
          const a = await runLegacy(loaded, input);
          const b = await runLegacy(baseline, input);
          assert.equal(a.error, undefined, a.error?.stack);
          assert.equal(b.error, undefined, b.error?.stack);
          assert.deepEqual(plain(a.calls), plain(b.calls));
          assert.equal(a.output, b.output);
        }
      });
      test('V3 ownership still prevents legacy pack replacement', async () => {
        const cog = generationContext(loaded.context);
        cog.evidencePack.items = [];
        const result = await runLegacy(loaded, { cog, v3Owned: true });
        assert.equal(result.error, undefined, result.error?.stack);
        assert.equal(result.calls.length, 1);
        assert.equal(cog.evidencePack.items.length, 0);
      });

      test('local trim keeps or omits each raw and typed document atomically and keeps the question', () => {
        const wrappers = [
          ['reference_file source="turn-resume"', 'reference_file'],
          ['evidence source_type="REFERENCE_FILE"', 'evidence'],
          ['evidence source_kind="mode_reference_chunk"', 'evidence'],
          ['evidence source_kind="mode_reference_file"', 'evidence'],
          ['evidence source_kind="okf_document_card"', 'evidence'],
        ];
        for (const [open, close] of wrappers) {
          const document = `<${open}>\n${(RESUME + '\n').repeat(40)}</${close}>`;
          const prompt = `${'Old public history.\n'.repeat(100)}${document}\n\nUSER:\n${QUESTION}`;
          const fitted = trim(prompt, document.length + 100);
          assert.ok(fitted.includes(document));
          const omitted = trim(prompt, 500);
          assert.ok(!omitted.includes('Mina Rao') && !omitted.includes(`</${close}>`));
          assert.match(omitted, /attached reference.*omitted/);
          assert.ok(omitted.endsWith(QUESTION));
          assert.ok(omitted.length <= 500);
        }
        const singleLine = `<reference_file>${RESUME.repeat(30)}</reference_file>\n${QUESTION}`;
        assert.ok(!trim(singleLine, 200).includes('Mina Rao'));
        assert.ok(trim(singleLine, 200).endsWith(QUESTION));
      });
      test('ordinary, design and speech trimming preserve the installed behavior', () => {
        const oldTrim = loadTrim(original, platform).trimUserContentToFit;
        const design = '<active_design>\nflowchart LR\na --> b\n</active_design>';
        const speech = '<conversation_so_far>\nPublic meeting header.\n' + 'old speech\n'.repeat(40) + '</conversation_so_far>';
        for (const body of ['ordinary\n'.repeat(100), design, speech, `${design}\n${speech}`]) {
          const text = `${body}\n\nUSER:\n${QUESTION}`;
          for (const max of [0, 10, 40, 100, 500, 2000, text.length]) assert.equal(trim(text, max), oldTrim(text, max));
        }
      });

      const direct = loadDirect(patched, platform);
      const directBaseline = loadDirect(original, platform);
      test('Direct Assist retains every complete short reference when the full set fits', () => {
        const files = [resumeFile(), { fileName: 'a.txt', content: 'A'.repeat(30) }, { fileName: 'b.txt', content: 'B'.repeat(25) }];
        const usable = direct.normalizeReferenceFiles(files);
        const expected = files.map((file) => `# ${file.fileName}\n\n${file.content}`).join('\n\n---\n\n');
        const allocated = direct.allocateNormalizedReferenceFiles(usable, expected.length);
        assert.equal(allocated.text, expected);
        assert.equal(allocated.includedFiles, 3);
        assert.ok(directBaseline.allocateNormalizedReferenceFiles(usable, expected.length).includedFiles < 3, 'reproduce the original floor bug');
      });
      test('Direct Assist fairly bounds an oversized file while retaining a short resume', () => {
        const files = direct.normalizeReferenceFiles([resumeFile(), { fileName: 'large.txt', content: 'big material '.repeat(10000) }]);
        const allocated = direct.allocateNormalizedReferenceFiles(files, 2000);
        assert.equal(allocated.includedFiles, 2);
        assert.equal(allocated.truncatedFiles, 1);
        assert.ok(allocated.text.includes(RESUME) && allocated.text.includes('TRUNCATED'));
        assert.ok(allocated.text.length <= 2000);
      });
      test('Direct Assist factual instruction is present only for surviving marked turn-resume evidence', () => {
        for (const files of [[resumeFile()], [resumeFile(), { fileName: 'mode-jd.txt', content: 'Mode job description.' }]]) {
          const prompt = direct.prepareDirectAssistPrompt(directInput({ referenceFiles: files }));
          assert.ok(prompt.systemPrompt.includes(FACT_RULE));
          assert.ok(prompt.userPrompt.includes('<reference_file>') && prompt.userPrompt.includes('Mina Rao'));
          assert.equal(prompt.request.referenceFiles[0][TURN_RESUME], true);
        }
        const stripped = direct.prepareDirectAssistPrompt(directInput({ maxContextChars: 1024, manualContext: 'm'.repeat(700), referenceFiles: [resumeFile('r'.repeat(1500))] }));
        assert.ok(!stripped.userPrompt.includes('<reference_file>'));
        assert.ok(!stripped.systemPrompt.includes(FACT_RULE));
      });
      test('Direct Assist no-reference requests preserve the complete installed prepared prompt', () => {
        for (const extra of [{}, { meetingTranscript: 'Public meeting.\n'.repeat(300) }, { source: 'screenshot', transcript: 'Explain this screen', imagePaths: ['fake.png'] }, { manualContext: 'Use Go', history: [{ role: 'user', content: 'Earlier ask' }] }]) {
          const input = directInput(extra);
          assert.deepEqual(plain(direct.prepareDirectAssistPrompt(input)), plain(directBaseline.prepareDirectAssistPrompt(input)));
        }
      });
      test('Direct Assist without a turn resume retains the original allocator even for existing mode files', () => {
        const sets = [
          [{ fileName: 'Current chat resume', content: RESUME }, { fileName: 'a.txt', content: 'A'.repeat(30) }, { fileName: 'b.txt', content: 'B'.repeat(25) }],
          [{ fileName: 'mode-large.txt', content: 'mode document '.repeat(10000) }, { fileName: 'mode-resume.txt', content: RESUME }],
          Array.from({ length: 8 }, (_, i) => ({ fileName: `mode-${i}.txt`, content: `Mode file ${i}.` })),
        ];
        for (const files of sets) {
          const normalized = direct.normalizeReferenceFiles(files);
          assert.equal(normalized.some((file) => Object.getOwnPropertySymbols(file).length > 0), false);
          for (const budget of [0, 300, 600, 1024, 2000, 64000]) {
            assert.deepEqual(plain(direct.allocateNormalizedReferenceFiles(normalized, budget)),
              plain(directBaseline.allocateNormalizedReferenceFiles(directBaseline.normalizeReferenceFiles(files), budget)));
          }
        }
      });
      test('mode-reference-only and pre-rendered reference requests retain the complete installed prompt', () => {
        const files = [{ fileName: 'Current chat resume', content: RESUME },
          ...Array.from({ length: 5 }, (_, i) => ({ fileName: `mode-${i}.txt`, content: `Mode reference ${i}.` }))];
        for (const extra of [{ referenceFiles: files }, { referenceContext: RESUME },
          { referenceFiles: files, referenceContext: 'Legacy mode reference material.' },
          { referenceFiles: JSON.parse(JSON.stringify([resumeFile()])) }]) {
          for (const maxContextChars of [1024, 2000, 64000]) {
            const input = directInput({ ...extra, maxContextChars, meetingTranscript: 'Public meeting.\n'.repeat(100) });
            const actual = direct.prepareDirectAssistPrompt(input);
            const expected = directBaseline.prepareDirectAssistPrompt(input);
            assert.deepEqual(plain(actual), plain(expected));
            assert.ok(!actual.systemPrompt.includes(FACT_RULE));
          }
        }
      });
      test('Direct Assist carries only explicit internal resume provenance through normalization and size bounding', () => {
        const bounded = direct.buildDirectAssistRequest(directInput({ maxContextChars: 1024, referenceFiles: [resumeFile('r'.repeat(3000)), { fileName: 'Current chat resume', content: 'A saved mode file.' }] }));
        assert.equal(bounded.referenceFiles[0].content.length, 1024);
        assert.equal(bounded.referenceFiles[0][TURN_RESUME], true);
        assert.equal(bounded.referenceFiles[1][TURN_RESUME], undefined);
        assert.equal(Object.isFrozen(bounded.referenceFiles[0]), true);
        assert.ok(!JSON.stringify(bounded).includes('natively.currentChatResume'));
        const empty = direct.prepareDirectAssistPrompt(directInput({ referenceFiles: [resumeFile('  ')] }));
        assert.ok(!empty.systemPrompt.includes(FACT_RULE));
      });
      test('mode-only diagram fitting and removal remain identical; marked resumes keep the same fitting behavior', () => {
        const designBlock = '<recent_transcript kind="active_design">\nTEST_DESIGN_ON_TABLE\n</recent_transcript>';
        for (const fittingTier of ['cloud', 'local', 'none']) {
          const modified = loadDirect(patched, platform);
          const installed = loadDirect(original, platform);
          for (const context of [modified, installed]) {
            context.resolveDirectAssistDiagram = () => ({ contractSignals: { test: true }, designBlock });
            context.diagramModules = () => ({ appendDiagramContract(base, _signals, { tier }) {
              return base + (tier === fittingTier ? `\nTEST_DIAGRAM_${tier}` : 'x'.repeat(600000));
            } });
          }
          const common = { history: [{ role: 'user', content: 'Update our drawing.' }] };
          const modeOnly = directInput({ ...common, referenceFiles: [{ fileName: 'mode-reference.txt', content: RESUME }] });
          const actual = modified.prepareDirectAssistPrompt(modeOnly);
          assert.deepEqual(plain(actual), plain(installed.prepareDirectAssistPrompt(modeOnly)));
          assert.ok(!actual.systemPrompt.includes(FACT_RULE));
          assert.equal(actual.userPrompt.includes('TEST_DESIGN_ON_TABLE'), fittingTier !== 'none');
          const withResume = modified.prepareDirectAssistPrompt(directInput({ ...common, referenceFiles: [resumeFile()] }));
          assert.ok(withResume.systemPrompt.includes(FACT_RULE));
          assert.equal(withResume.systemPrompt.includes('TEST_DIAGRAM_'), fittingTier !== 'none');
          assert.equal(withResume.userPrompt.includes('TEST_DESIGN_ON_TABLE'), fittingTier !== 'none');
          if (fittingTier !== 'none') assert.ok(withResume.systemPrompt.endsWith(`TEST_DIAGRAM_${fittingTier}`));
        }
      });
      test('the installed Direct Assist dispatch strips denied references while preserving allowed request data', async () => {
        const prepared = direct.prepareDirectAssistPrompt(directInput({ referenceFiles: [resumeFile()],
          history: [{ role: 'user', content: HISTORY }] }));
        const allowed = await runDirectDispatch(loaded, prepared);
        assert.equal(allowed.error, undefined, allowed.error?.stack);
        assert.equal(allowed.calls.length, 1);
        assert.ok(allowed.calls[0][0].includes('Mina Rao'));
        assert.ok(allowed.calls[0][1].includes(FACT_RULE));
        const noDocument = await runDirectDispatch(loaded, prepared, { reference_files: false });
        assert.equal(noDocument.error, undefined, noDocument.error?.stack);
        assert.equal(noDocument.calls.length, 1);
        assert.ok(!noDocument.calls[0][0].includes('Mina Rao'));
        assert.ok(noDocument.calls[0][0].includes('Describe my recent work.'));
        const noHistory = await runDirectDispatch(loaded, prepared, { transcript: false });
        assert.equal(noHistory.error, undefined, noHistory.error?.stack);
        assert.ok(noHistory.calls[0][0].includes('Mina Rao'));
        assert.ok(!noHistory.calls[0][0].includes(HISTORY));
      });
      test('the installed Direct Assist dispatch refuses withheld current-turn speech', async () => {
        const prepared = direct.prepareDirectAssistPrompt(directInput({ source: 'screenshot', transcript: 'Explain the screen in Go.' }));
        const result = await runDirectDispatch(loaded, prepared, { transcript: false });
        assert.equal(result.error?.code, 'TRANSCRIPT_BLOCKED_BY_PRIVACY');
        assert.equal(result.calls.length, 0);
      });
      test('Direct Assist preserves the installed reported-window, Ollama and gateway caps', () => {
        const input = directInput({ maxContextChars: 900000, contextWindowTokens: 16000 });
        assert.equal(direct.buildDirectAssistRequest(input).maxContextChars, (16000 - 4096 - 1000) * 4);
        assert.equal(direct.buildDirectAssistRequest({ ...input, selection: { provider: 'ollama', model: 'small' } }).maxContextChars, (8192 - 4096 - 1000) * 4);
        assert.equal(direct.buildDirectAssistRequest({ ...input, contextWindowTokens: 131072, selection: { provider: 'natively', model: 'gateway' } }).maxContextChars, 100000);
      });
      test('packaged prompt debug remains disabled even when explicitly armed by environment', () => {
        const context = sandbox(platform);
        context.process.env.NATIVELY_PROMPT_DEBUG = '1';
        const originalFetch = () => { assert.fail('packaged recorder must not fetch'); };
        context.fetch = originalFetch;
        context.require = (name) => {
          if (name === 'electron') return { app: { isPackaged: true } };
          if (name === 'crypto') return require('node:crypto');
          assert.fail(`packaged recorder must not access ${name}`);
        };
        runCode(context, moduleSlice(patched, 'electron/llm/promptDebug.ts'));
        runCode(context, 'init_promptDebug();');
        assert.equal(context.isPromptDebugEnabled(), false);
        assert.equal(context.fetch, originalFetch);
        context.notePromptComposition({ system: 'SYS', user: RESUME });
        assert.equal(context.__nativelyPromptDebug, undefined, 'no private document can enter the packaged debug ring');
        assert.equal(moduleSlice(patched, 'electron/llm/promptDebug.ts'), moduleSlice(original, 'electron/llm/promptDebug.ts'));
      });
    });
  }
});
