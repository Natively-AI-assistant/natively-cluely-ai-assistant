import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (file) => path.join(root, 'dist-electron/electron', file);
const electronPath = require.resolve('electron');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-turn-resume-'));
after(() => fs.rmSync(userData, { recursive: true, force: true }));
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: {
  app: { isReady: () => true, getPath: () => userData, getVersion: () => '0.0.0-test' },
  safeStorage: { isEncryptionAvailable: () => false },
} };
const { LLMHelper } = require(dist('LLMHelper.js'));
const { buildTurnReferencePack, turnReferenceShouldGovern } = require(dist('context-intelligence/retrieval/turn-reference.js'));
const { planAnswer } = require(dist('llm/AnswerPlanner.js'));
const { SourceAuthorityKernel } = require(dist('intelligence/context-os/SourceAuthorityKernel.js'));
const { resolveTurnSourceDecision } = require(dist('llm/turnSourceDecision.js'));
const { buildCustomModeExecutionContract } = require(dist('llm/customModeExecutionContract.js'));
const { trimUserContentToFit } = require(dist('llm/localContextTrim.js'));
const { DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE } = require(dist('llm/ProviderRouter.js'));

const resume = 'Name: Mina Rao. Current role: backend engineer at Orchard Systems. Experience: led the Juniper Payments migration and reduced p95 latency by 37%. Skills: Go, PostgreSQL.';
const history = 'HISTORY_ONLY_SECRET: last week we chose blue.';
const question = 'Introduce yourself';

function generationContext(withModeReference = false, turnQuestion = question) {
  const question = turnQuestion;
  const decision = resolveTurnSourceDecision({
    sourceContract: { sourceAuthority: 'reference_files_only', defaultOwner: 'reference_files', allowedExplicitSwitches: [] },
    explicitRequest: 'reference_files',
    availability: { hasReferenceFiles: true, hasProfileFacts: false, hasJobDescription: false, hasLiveTranscript: false, hasMeetingRag: false },
  });
  const executionContract = buildCustomModeExecutionContract({
    question, streamRoute: 'manual_chat_stream', modeId: 'saved-profile-mode', answerType: 'identity_recall',
    isCustomMode: false, isDocGroundedCustomModeActive: false, hasReferenceFiles: true,
    hasCustomPrompt: false, hasLiveTranscript: false, hasProfileFacts: false,
    hasMeetingRag: false, hasLongTermMemory: false,
    persistedSourceAuthority: 'reference_files_only', userExplicitSource: 'reference_files', turnSourceDecision: decision,
  });
  const contract = new SourceAuthorityKernel().build({
    surface: 'manual_chat', question, activeModeId: null, sourceAuthority: executionContract.sourceAuthority,
    answerShape: 'general', voicePerspective: 'first_person_candidate', enforcement: 'enforce',
    hasReferenceFiles: true, hasProfileFacts: false, hasLiveTranscript: false,
    turnSourceDecision: decision, turnId: 'turn-resume-test',
  });
  let pack = buildTurnReferencePack(resume, question, contract);
  if (withModeReference) {
    const modePack = { ...pack, items: [{ ...pack.items[0], evidenceId: 'saved-jd:1', sourceId: 'saved-jd',
      text: 'Role requirement in the attached job description: Orchard Systems needs Go and PostgreSQL.' }] };
    pack = buildTurnReferencePack(resume, question, contract, modePack);
  }
  return { contract, turnQuestion: question, evidencePack: pack,
    modeSnapshot: { modeId: null, modeName: null, sourceAuthority: 'reference_files_only' },
    turnSourceDecision: decision, govern: true };
}

async function run({ policy = {}, governed = false, localFallback = false, corruptPack = false, reference = resume, withModeReference = false, askedQuestion = question, imagePaths } = {}) {
  const calls = [];
  const h = Object.create(LLMHelper.prototype);
  h.useOllama = localFallback;
  h.checkOllamaAvailable = async () => false;
  h.ensureOllamaModelSelected = async () => localFallback;
  h.currentModelId = 'gpt-test';
  h.pickConfiguredCustomProviderForFallback = () => null;
  h.getActiveModeGroundingInfo = () => null;
  h.isOpenAiModel = () => true;
  h.getProviderScopePolicy = () => policy;
  h.injectLanguageInstruction = (text) => text;
  h.resolveLocalSystemPrompt = (text) => text;
  h.resolveOutboundVisionDecision = async () => ({ decision: { action: 'allow' }, localAvailable: false });
  h._openaiClient = {};
  for (const name of Object.getOwnPropertyNames(LLMHelper.prototype)) {
    if (/^streamWith/.test(name)) h[name] = async function* (...args) { calls.push({ name, args }); yield 'Mina Rao at Orchard Systems.'; };
  }
  h.streamVisionWithFallback = async function* (payload) {
    calls.push({ name: 'streamVisionWithFallback', args: [payload.userContent, payload.imagePaths, payload.systemPrompt] });
    yield 'Screen answer.';
  };
  const plan = planAnswer({ question: askedQuestion, source: 'manual_input', speakerPerspective: 'user' });
  const shouldGovern = governed === 'auto' ? Boolean(reference) && turnReferenceShouldGovern(askedQuestion, plan.profileContextPolicy, Boolean(imagePaths?.length)) : governed;
  const cog = shouldGovern ? generationContext(withModeReference, askedQuestion) : undefined;
  if (corruptPack) cog.evidencePack.items = [];
  const outputs = [];
  let error;
  try {
    for await (const piece of LLMHelper.prototype._streamChatInner.call(h, askedQuestion, imagePaths, history, 'SYS',
      false, true, [], undefined, 0, { referenceContext: reference, contextOsGeneration: cog, answerType: plan.answerType, forbiddenContextLayers: plan.forbiddenContextLayers })) outputs.push(piece);
  } catch (caught) { error = caught; }
  return { calls, error, output: outputs.join(''), cog, h };
}

for (const governed of [false, true]) {
  test(`legacy transport sends factual resume independently of history (governed=${governed})`, async () => {
    const { calls, error, cog } = await run({ governed });
    assert.equal(error, undefined, error?.stack);
    assert.equal(calls.length, 1, 'must actually dispatch to the selected provider');
    assert.equal(calls[0].name, 'streamWithOpenai');
    const prompt = calls[0].args[0];
    assert.ok(prompt.includes('Mina Rao'));
    assert.ok(prompt.includes('37%'));
    assert.ok(prompt.includes('HISTORY_ONLY_SECRET'));
    assert.ok(prompt.endsWith(question), 'the actual question must remain last for local model trimming');
    const trimmed = trimUserContentToFit(prompt, 100);
    assert.ok(trimmed.endsWith(question));
    assert.ok(!trimmed.includes('Mina Rao'), 'a reference too large for the local budget must be omitted atomically');
    if (governed) {
      assert.ok(prompt.includes('<evidence_pack'));
      assert.ok(prompt.includes('&lt;reference_file'));
      assert.equal(cog.finalPromptValidation.ok, true, JSON.stringify(cog.finalPromptValidation));
    } else {
      assert.ok(prompt.includes('<reference_file'));
    }
  });

  test(`legacy reference_files denial dispatches no resume to cloud (governed=${governed})`, async () => {
    const result = await run({ governed, policy: { reference_files: false } });
    assert.equal(result.error, undefined, result.error?.stack);
    assert.deepEqual(result.calls, []);
    assert.equal(result.output, DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE);
    assert.ok(!result.output.includes('Mina Rao'));
  });

  test(`legacy transcript/profile denial retains resume but omits history (governed=${governed})`, async () => {
    const result = await run({ governed, policy: { transcript: false, profile_history: false } });
    assert.equal(result.error, undefined, result.error?.stack);
    assert.equal(result.calls.length, 1);
    const prompt = result.calls[0].args[0];
    assert.ok(prompt.includes('Mina Rao'));
    assert.ok(!prompt.includes('HISTORY_ONLY_SECRET'));
  });
}

test('actual planner classification and attachment ownership cover English and Chinese personal asks', () => {
  const expectations = [
    ['Introduce yourself', 'identity_answer', 'required'],
    ['Tell me about my experience', 'experience_answer', 'required'],
    ['结合我的简历做个自我介绍', 'unknown_answer', 'allowed'],
  ];
  for (const [question, type, policy] of expectations) {
    const plan = planAnswer({ question, source: 'manual_input', speakerPerspective: 'user' });
    assert.equal(plan.answerType, type);
    assert.equal(plan.profileContextPolicy, policy);
    assert.equal(turnReferenceShouldGovern(question, policy, false), true);
    assert.equal(turnReferenceShouldGovern(question, policy, true), false, 'screenshots keep their own dispatch/evidence route');
  }
});

test('strict saved reference modes count the turn attachment as available without forcing a generic mode policy', () => {
  const plan = planAnswer({ question: 'Explain consistent hashing', source: 'manual_input', speakerPerspective: 'user' });
  assert.equal(turnReferenceShouldGovern('Explain consistent hashing', plan.profileContextPolicy, false), false);
  const strictDecision = resolveTurnSourceDecision({
    sourceContract: { sourceAuthority: 'reference_files_only', defaultOwner: 'reference_files', allowedExplicitSwitches: [] },
    availability: { hasReferenceFiles: Boolean(resume), hasProfileFacts: false, hasJobDescription: false, hasLiveTranscript: false, hasMeetingRag: false },
  });
  assert.equal(strictDecision.owner, 'reference_files');
  assert.notEqual(strictDecision.outcome, 'source_unavailable');
  assert.ok(strictDecision.allowedEvidenceKinds.includes('reference_files'));
  const genericContract = buildCustomModeExecutionContract({
    question: 'Explain consistent hashing', streamRoute: 'manual_chat_stream', modeId: null, answerType: plan.answerType,
    isCustomMode: false, isDocGroundedCustomModeActive: false, hasReferenceFiles: Boolean(resume),
    hasCustomPrompt: false, hasLiveTranscript: false, hasProfileFacts: false, hasMeetingRag: false, hasLongTermMemory: false,
    persistedSourceAuthority: null,
  });
  assert.notEqual(genericContract.sourceAuthority, 'reference_files_only');
});

test('an unrelated technical turn retains ordinary generation with supplemental resume evidence', async () => {
  const result = await run({ governed: 'auto', askedQuestion: 'Explain consistent hashing' });
  assert.equal(result.error, undefined, result.error?.stack);
  assert.equal(result.cog, undefined);
  assert.equal(result.calls.length, 1);
  const prompt = result.calls[0].args[0];
  assert.ok(prompt.includes('<reference_file'));
  assert.ok(prompt.includes('Mina Rao'));
  assert.ok(!prompt.includes('<evidence_pack'));
  assert.ok(!prompt.includes('using ONLY the evidence_pack'));
  assert.ok(prompt.endsWith('Explain consistent hashing'));
});

test('an attached screen keeps multimodal dispatch with resume as supplemental reference', async () => {
  const imagePaths = ['current-screen.png'];
  const result = await run({ governed: 'auto', askedQuestion: 'Explain what is on the screen', imagePaths });
  assert.equal(result.error, undefined, result.error?.stack);
  assert.equal(result.cog, undefined);
  assert.equal(result.calls.length, 1, result.output);
  assert.equal(result.calls[0].name, 'streamVisionWithFallback');
  assert.deepEqual(result.calls[0].args[1], imagePaths);
  assert.ok(result.calls[0].args[0].includes('Mina Rao'));
  assert.ok(!result.calls[0].args[0].includes('<evidence_pack'));
});

test('attachment source decision flows through execution contract and kernel without a saved profile', () => {
  const context = generationContext();
  assert.equal(context.contract.sourceOwner, 'reference_files');
  assert.ok(context.contract.allowedSources.some((source) => source.sourceKind === 'mode_reference_chunk' && source.authority === 'evidence'));
  assert.ok(!context.contract.allowedSources.some((source) => source.sourceKind === 'profile_resume' && source.authority === 'evidence'));
  assert.deepEqual(context.turnSourceDecision.requiredEvidenceKinds, ['reference_files']);
  assert.ok(context.evidencePack.items[0].text.includes('Mina Rao'));
});

test('governed resume supplements compatible saved mode reference/JD evidence', async () => {
  const result = await run({ governed: true, withModeReference: true });
  assert.equal(result.error, undefined, result.error?.stack);
  assert.equal(result.calls.length, 1);
  const prompt = result.calls[0].args[0];
  assert.ok(prompt.includes('Mina Rao'));
  assert.ok(prompt.includes('Role requirement in the attached job description'));
  assert.equal(result.cog.finalPromptValidation.ok, true);
  assert.deepEqual(result.cog.evidencePack.items.map((item) => item.sourceId), ['turn-resume', 'saved-jd']);
});

test('reference denial uses existing on-device fallback and keeps framed evidence on that route', async () => {
  const result = await run({ policy: { reference_files: false }, localFallback: true });
  assert.equal(result.error, undefined, result.error?.stack);
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].name, 'streamWithOllama');
  assert.ok(result.calls[0].args[0].includes('<reference_file'));
  assert.ok(result.calls[0].args[0].includes('Mina Rao'));
});

test('governed pack failure cannot silently fall back to raw reference dispatch', async () => {
  const result = await run({ governed: true, corruptPack: true });
  assert.deepEqual(result.calls, []);
  assert.ok(result.error || !result.output.includes('Mina Rao'));
});

test('no reference option keeps the ordinary legacy prompt free of attachment facts', async () => {
  const result = await run({ reference: '' });
  assert.equal(result.error, undefined, result.error?.stack);
  assert.equal(result.calls.length, 1);
  assert.ok(!result.calls[0].args[0].includes('Mina Rao'));
  assert.ok(!result.calls[0].args[0].includes('<reference_file'));
});
