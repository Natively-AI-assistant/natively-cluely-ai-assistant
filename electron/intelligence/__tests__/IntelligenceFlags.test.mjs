// node:test — Intelligence OS feature-flag module.
// Validates: default OFF, env override on/off, settings precedence, snapshot, __reset.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isIntelligenceFlagEnabled,
  isIntelligenceTraceEnabled,
  isDurableMemoryWindowEnabled,
  intelligenceFlagSnapshot,
  __resetIntelligenceFlagsCache,
} from '../../../dist-electron/electron/intelligence/intelligenceFlags.js';

const ENV_KEYS = [
  'NATIVELY_INTELLIGENCE_TRACE', 'NATIVELY_DURABLE_MEMORY_WINDOW', 'NATIVELY_INTELLIGENCE_OS',
  'NATIVELY_PROFILE_TREE_V2', 'NATIVELY_CONTEXT_ROUTER_V2', 'NATIVELY_LIVE_TRANSCRIPT_BRAIN',
  'NATIVELY_PROMPT_ASSEMBLER_V2', 'NATIVELY_ANSWER_DIVERSITY_GUARD', 'NATIVELY_MEETING_MEMORY_V2',
  'NATIVELY_MEETING_SUMMARY_V3', 'NATIVELY_MEETING_MODE_AUTODETECT', 'NATIVELY_FOLLOWUP_DRAFT_V2',
  'NATIVELY_SPEAKER_LABELS_V1', 'NATIVELY_MEETING_NOTES_STRUCTURED_OUTPUT',
  'NATIVELY_MEETING_SUMMARY_LLM_POLISH', 'NATIVELY_SPEAKER_DIARIZATION_V1',
  'NATIVELY_GLOBAL_SEARCH_V2', 'NATIVELY_IN_MEETING_SEARCH_V2', 'NATIVELY_CONVERSATION_MEMORY_V2',
  'NATIVELY_LECTURE_INTELLIGENCE_V2', 'NATIVELY_DIAGRAM_INTELLIGENCE', 'NATIVELY_HINDSIGHT_MEMORY',
  'NATIVELY_HINDSIGHT_LIVE_RECALL', 'NATIVELY_HINDSIGHT_POST_MEETING_RETAIN',
  'NATIVELY_RAG_CONFIDENCE_GATE', 'NATIVELY_RAG_LOCAL_RERANK', 'NATIVELY_RAG_RRF_FUSION', 'NATIVELY_RAG_SPECULATIVE_RERANK',
  'NATIVELY_OKF_KNOWLEDGE_PACKS', 'NATIVELY_OKF_MARKDOWN_EXPORT', 'NATIVELY_OKF_HYBRID_RETRIEVAL',
  'NATIVELY_OKF_GRAPH_EXPANSION', 'NATIVELY_OKF_KNOWLEDGE_UI', 'NATIVELY_OKF_USER_EDITABLE_CARDS',
  'NATIVELY_OKF_PROFILE_PACKS', 'NATIVELY_OKF_PROFILE_HYBRID_RETRIEVAL', 'NATIVELY_OKF_PROFILE_MARKDOWN_EXPORT',
  'NATIVELY_OKF_PROFILE_GRAPH_EXPANSION', 'NATIVELY_OKF_PROFILE_KNOWLEDGE_UI',
  'NATIVELY_DOC_GROUNDED_STRICT_ISOLATION', 'NATIVELY_CUSTOM_MODE_SOURCE_ENFORCEMENT',
  'NATIVELY_DOC_GROUNDED_FALSE_REFUSAL_REPAIR', 'NATIVELY_JIT_FINAL_ANSWER_ENFORCED',
  'NATIVELY_CONTEXT_OS', 'NATIVELY_CONTEXT_OS_MANUAL_CHAT', 'NATIVELY_CONTEXT_OS_WTA',
  'NATIVELY_CONTEXT_OS_RECAP_FOLLOWUP', 'NATIVELY_CONTEXT_OS_EVIDENCE_PACK',
  'NATIVELY_CONTEXT_OS_MEMORY_SAFETY', 'NATIVELY_CONTEXT_OS_ENFORCE_CAPABILITIES',
  'NATIVELY_CONTEXT_OS_PROPERTY_VALIDATION', 'NATIVELY_CONTEXT_OS_MULTI_FAMILY_EVIDENCE',
  // Pre-existing gap closed 2026-07-25 (found while adding NATIVELY_TURN_IDENTITY_V2
  // below): NATIVELY_ANSWER_RELEVANCE_GUARD_LIVE was added to intelligenceFlags.ts's
  // FLAGS registry but never added here, so this test's own length-parity assertion
  // was already red at HEAD (53 !== 52, confirmed via git stash) before this change.
  'NATIVELY_ANSWER_RELEVANCE_GUARD_LIVE',
  'NATIVELY_PROMPT_COMPOSER_V2',
  'NATIVELY_ATOMIC_JD_PROFILE_PACK',
  'NATIVELY_PRONOUN_REGEX_SHADOW_OBSERVATION',
  // EvidencePack impossible-evidence-state gate, Stage 0/1 (answer-pipeline-rebuild,
  // 2026-07-28) — dev/test-only, same pattern.
  'NATIVELY_CONTEXT_OS_IMPOSSIBLE_STATE_GATE_SHADOW',
  'NATIVELY_CONTEXT_OS_IMPOSSIBLE_STATE_GATE_ENFORCE_FORBIDDEN',
  // Prompt System v2 (2026-08-01) — default OFF everywhere (including dev/test).
  'NATIVELY_PROMPT_SYSTEM_V2',
];

// The full flag set — Meeting Notes V3 product flags intentionally ship default ON;
// the rest remain additive/opt-in default OFF.
const ALL_FLAG_KEYS = [
  // WTA audit flags (2026-08-18, both default OFF — shadow/observe-only).
  'questionLedgerShadow',
  'wtaClauseCoverageRepair',
  'trace', 'durableMemoryWindow', 'profileTreeV2', 'contextRouterV2',
  'liveTranscriptBrain', 'promptAssemblerV2', 'answerDiversityGuard', 'meetingMemoryV2',
  'meetingSummaryV3', 'meetingModeAutoDetect', 'followUpDraftV2', 'speakerLabelsV1',
  'meetingSummaryLlmPolish', 'meetingNotesLeanExtraction', 'meetingNotesMergedPolish', 'meetingNotesLargeChunks', 'speakerDiarizationV1',
  'globalSearchV2', 'inMeetingSearchV2', 'conversationMemoryV2',
  'chatHistoryMultiTurn', 'lectureIntelligenceV2', 'diagramIntelligence', 'systemDesignDiagrams',
  'hindsightMemory', 'hindsightLiveRecall', 'hindsightPostMeetingRetain',
  'ragConfidenceGate', 'ragLocalRerank', 'ragRrfFusion', 'ragSpeculativeRerank',
  'extensionRerankers',
  'okfKnowledgePacks', 'okfMarkdownExport', 'okfHybridRetrieval', 'okfGraphExpansion',
  'okfKnowledgeUi', 'okfUserEditableCards',
  'okfProfilePacks', 'okfProfileHybridRetrieval', 'okfProfileMarkdownExport',
  'okfProfileGraphExpansion', 'okfProfileKnowledgeUi',
  'docGroundedStrictIsolation', 'customModeSourceEnforcement', 'docGroundedFalseRefusalRepair',
  'jitFinalAnswerEnforced',
  // Context OS / Source Authority Kernel (2026-07-10). The first six were
  // promoted from isInternalDevTestContext() to unconditional `true`
  // (2026-07-18, grounding campaign — see DEFAULT_ON_KEYS below). All three
  // remaining flags were LATER ALSO promoted to unconditional `true`
  // (2026-08-30, user-directed override, in two batches — see DEFAULT_ON_KEYS
  // below).
  'contextOsEnabled', 'contextOsManualChatEnabled', 'contextOsWtaEnabled',
  'contextOsRecapFollowupEnabled', 'contextOsEvidencePackEnabled', 'contextOsMemorySafetyEnabled',
  'contextOsEnforceSourceCapabilities', 'contextOsPropertyValidation',
  'contextOsMultiFamilyEvidenceEnabled',
  // Pre-existing gap closed 2026-07-25 (see the matching ENV_KEYS comment above).
  'answerRelevanceGuardLive',
  // Phase 6 Slice 5 (context-rebuild, 2026-07-25) — promoted to unconditional
  // `true` (2026-08-30, see DEFAULT_ON_KEYS below).
  'atomicJdProfilePackGeneration',
  // Phase 6 Slice 4 item 2 follow-up (context-rebuild, 2026-07-26) — promoted to
  // unconditional `true` (2026-08-30, see DEFAULT_ON_KEYS below).
  'pronounRegexShadowObservation',
  // EvidencePack impossible-evidence-state gate, Stage 0 AND Stage 1 (answer-
  // pipeline-rebuild, 2026-07-28) — both promoted to unconditional `true`
  // (2026-08-30, two SEPARATE user-directed overrides; see DEFAULT_ON_KEYS below).
  'contextOsImpossibleStateGateShadow',
  'contextOsImpossibleStateGateEnforceForbidden',
  // Prompt System v2 (2026-08-01) — default OFF everywhere (including dev/test):
  // the legacy prompt suite must keep passing byte-for-byte until deliberate rollout.
  'promptSystemV2',
  // WTA governance yields to a V3-composed turn (2026-08-28) — default ON,
  // literal (never isInternalDevTestContext): it restores the !v3OwnedTurn
  // invariant LLMHelper already enforces, and a fix for a production-only
  // failure must not resolve differently in dev/test.
  'wtaGovernanceYieldsToV3',
  // The doc-grounded validator checks the block that was SENT (2026-08-28) —
  // default ON, literal (never isInternalDevTestContext).
  'docGroundedValidatorUsesSentEvidence',
  // Provider Performance Profile (2026-09-08). All four default ON:
  //   providerPerformanceProfile      observe-only recording; changes no deadline
  //   adaptiveStreamIdle              derives the stall guard from observed gaps,
  //                                   clamped to [2500, 8000] so nothing ever waits
  //                                   LONGER than the shipped constant
  //   adaptiveTtft                    may only WIDEN the shipped first-token ceiling
  //   providerPerformanceDiagnostics  read-only surface; no request behaviour
  'providerPerformanceProfile',
  'adaptiveStreamIdle',
  'adaptiveTtft',
  'providerPerformanceDiagnostics',
  // The two BILLABLE flags (2026-09-08), default OFF — deliberately unlike the
  // four above, which default ON because nothing they do can spend money.
  'calibration',
  'capabilityProbe',
  // Provider performance, second wave (2026-09-08).
  //   adaptiveConnectTimeout  widen-only connect timeout; its own flag so it is
  //                           not coupled to adaptiveTtft. Default ON.
  //   adaptiveImageQuality    the only adaptive consumer that visibly DEGRADES
  //                           output, so unlike the rest it defaults OFF.
  'adaptiveConnectTimeout',
  'adaptiveImageQuality',
];

const DEFAULT_ON_KEYS = new Set([
  // Multi-turn chat history (2026-08-29). Default ON via a plain literal: it guards
  // a regression fix, and a dev/test-only default would pin a behaviour users never get.
  'chatHistoryMultiTurn',
  // System-design diagram artifacts (2026-10-01). Default ON via a plain literal:
  // one switch for the prompt contract and the renderer.
  'systemDesignDiagrams',
  'meetingSummaryV3',
  'meetingModeAutoDetect',
  'followUpDraftV2',
  'speakerLabelsV1',
  'meetingSummaryLlmPolish',
  'meetingNotesLeanExtraction',
  'meetingNotesMergedPolish',
  // Safety isolation gates default ON. okf*/okfProfile* dev/test-default flags
  // resolve to isInternalDevTestContext() = FALSE under this bare node harness.
  'docGroundedStrictIsolation',
  'docGroundedFalseRefusalRepair',
  // Full-JIT final-answer law — unconditionally `true` everywhere (the intended
  // production policy, not a dev/test-only experiment), restored 2026-07-14
  // after the 2026-07-09 stability rollback was resolved.
  'jitFinalAnswerEnforced',
  // Context OS core pipeline — promoted from dev/test-only to unconditional
  // production default-ON (2026-07-18, grounding campaign) after live
  // verification (H4/NEW-3/THESIS-091/C8 traces, real MiniMax-M3, real
  // documents). contextOsEnforceSourceCapabilities/contextOsPropertyValidation/
  // contextOsMultiFamilyEvidenceEnabled are SEPARATE stricter flags not
  // covered by this promotion — they stay dev/test-only (isInternalDevTestContext).
  'contextOsEnabled',
  'contextOsManualChatEnabled',
  'contextOsWtaEnabled',
  'contextOsRecapFollowupEnabled',
  'contextOsEvidencePackEnabled',
  'contextOsMemorySafetyEnabled',
  // Prompt System v2 — promoted to production default-ON (2026-08-02) after the
  // 8-run benchmark campaign (see the intelligenceFlags.ts promotion comment).
  'promptSystemV2',
  // WTA governance yields to a V3-composed turn (2026-08-28) — default ON,
  // literal (never isInternalDevTestContext): it restores the !v3OwnedTurn
  // invariant LLMHelper already enforces, and a fix for a production-only
  // failure must not resolve differently in dev/test.
  'wtaGovernanceYieldsToV3',
  // The doc-grounded validator checks the block that was SENT (2026-08-28) —
  // default ON, literal (never isInternalDevTestContext).
  'docGroundedValidatorUsesSentEvidence',
  // Provider Performance Profile (2026-09-08) — all four ON by plain literals.
  // The two that change behaviour are bounded so that ON can only ever be safer
  // or equal: the stall guard is clamped at or below today's constant, and the
  // TTFT filter may only widen.
  'providerPerformanceProfile',
  'adaptiveStreamIdle',
  'adaptiveTtft',
  'providerPerformanceDiagnostics',
  // Widen-only, so ON can only ever buy a slow network more room.
  'adaptiveConnectTimeout',
  // Promoted to unconditional `true` (2026-08-30, dev/prod parity audit):
  // both are pure shadow-observation side channels (divergence logging only,
  // zero change to any real return value), so there is no risk to running
  // them in production.
  'pronounRegexShadowObservation',
  'contextOsImpossibleStateGateShadow',
  // Promoted to unconditional `true` (2026-08-30, SEPARATE user-directed
  // override — no packaged-build/real-traffic validation, unlike the shadow
  // pair above which are risk-free by construction). See each flag's
  // intelligenceFlags.ts comment for the specific risk it carries.
  'ragConfidenceGate',
  'ragLocalRerank',
  'ragSpeculativeRerank',
  'okfKnowledgePacks',
  'okfHybridRetrieval',
  'okfProfilePacks',
  'okfProfileHybridRetrieval',
  'atomicJdProfilePackGeneration',
  'contextOsEnforceSourceCapabilities',
  'contextOsPropertyValidation',
  'contextOsImpossibleStateGateEnforceForbidden',
  // Promoted to unconditional `true` (2026-08-30, third/final batch of the
  // same user-directed override). okfMarkdownExport/okfProfileMarkdownExport
  // are low-risk (explicit user export action, no retrieval/generation
  // feedback); contextOsMultiFamilyEvidenceEnabled is a real evidence-
  // handling change, same risk class as the enforcement gates above.
  'okfMarkdownExport',
  'okfProfileMarkdownExport',
  'contextOsMultiFamilyEvidenceEnabled',
]);

const expectedDefault = (key) => DEFAULT_ON_KEYS.has(key) ? true : false;

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
  __resetIntelligenceFlagsCache();
}

describe('intelligenceFlags', () => {
  beforeEach(clearEnv);
  afterEach(clearEnv);

  test('every flag resolves to its documented default', () => {
    assert.equal(isIntelligenceTraceEnabled(), false);
    assert.equal(isDurableMemoryWindowEnabled(), false);
    for (const key of ALL_FLAG_KEYS) {
      assert.equal(isIntelligenceFlagEnabled(key), expectedDefault(key), `flag ${key} default mismatch`);
    }
  });

  test('the full prompt flag set is present in the snapshot', () => {
    const snap = intelligenceFlagSnapshot();
    for (const key of ALL_FLAG_KEYS) {
      assert.ok(key in snap, `snapshot missing flag: ${key}`);
      assert.equal(snap[key], expectedDefault(key));
    }
    // Snapshot must not invent extra keys.
    assert.equal(Object.keys(snap).length, ALL_FLAG_KEYS.length);
  });

  test('a newly-added flag can be toggled by env independently', () => {
    process.env.NATIVELY_CONTEXT_ROUTER_V2 = 'on';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceFlagEnabled('contextRouterV2'), true);
    // Others stay off.
    assert.equal(isIntelligenceFlagEnabled('profileTreeV2'), false);
  });

  test('env override turns a flag ON', () => {
    process.env.NATIVELY_INTELLIGENCE_TRACE = '1';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceTraceEnabled(), true);
  });

  test('env override accepts on/true/enabled/yes', () => {
    for (const v of ['on', 'true', 'enabled', 'yes', '1']) {
      process.env.NATIVELY_DURABLE_MEMORY_WINDOW = v;
      __resetIntelligenceFlagsCache();
      assert.equal(isDurableMemoryWindowEnabled(), true, `value ${v} should enable`);
    }
  });

  test('env override OFF wins even if default were ON', () => {
    for (const v of ['off', 'false', '0', 'disabled', 'no']) {
      process.env.NATIVELY_INTELLIGENCE_TRACE = v;
      __resetIntelligenceFlagsCache();
      assert.equal(isIntelligenceTraceEnabled(), false, `value ${v} should disable`);
    }
  });

  test('unknown env value falls through to default OFF', () => {
    process.env.NATIVELY_INTELLIGENCE_TRACE = 'maybe';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceTraceEnabled(), false);
  });

  test('snapshot reflects resolved state', () => {
    const snap0 = intelligenceFlagSnapshot();
    for (const [key, val] of Object.entries(snap0)) assert.equal(val, expectedDefault(key));
    process.env.NATIVELY_INTELLIGENCE_TRACE = 'on';
    __resetIntelligenceFlagsCache();
    const snap1 = intelligenceFlagSnapshot();
    assert.equal(snap1.trace, true);
    assert.equal(snap1.durableMemoryWindow, false);
  });

  test('reads defensively — never throws when settings unavailable', () => {
    // SettingsManager.getInstance() will throw in this headless context; the module
    // must swallow it and return the default.
    assert.doesNotThrow(() => isIntelligenceFlagEnabled('trace'));
    assert.doesNotThrow(() => intelligenceFlagSnapshot());
  });
});
