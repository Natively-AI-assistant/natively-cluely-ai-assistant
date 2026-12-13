// PHASE 19 — Rollout + backward compatibility. Verifies every feature flag defaults
// OFF (old behavior preserved), can be enabled independently, and the memory provider
// falls back to Noop when its flag is off — the app works in both states.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isIntelligenceFlagEnabled,
  intelligenceFlagSnapshot,
  __resetIntelligenceFlagsCache,
} from '../../../dist-electron/electron/intelligence/intelligenceFlags.js';
import { LongTermMemoryService } from '../../../dist-electron/electron/intelligence/memory/LongTermMemoryService.js';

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
  // Prompt System v2 — promoted default-ON 2026-08-02 (benchmark campaign;
  // see the intelligenceFlags.ts promotion comment).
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
  // same user-directed override).
  'okfMarkdownExport',
  'okfProfileMarkdownExport',
  'contextOsMultiFamilyEvidenceEnabled',
]);

const expectedDefault = (key) => DEFAULT_ON_KEYS.has(key) ? true : false;

const FLAG_ENV = {
  profileTreeV2: 'NATIVELY_PROFILE_TREE_V2',
  contextRouterV2: 'NATIVELY_CONTEXT_ROUTER_V2',
  liveTranscriptBrain: 'NATIVELY_LIVE_TRANSCRIPT_BRAIN',
  promptAssemblerV2: 'NATIVELY_PROMPT_ASSEMBLER_V2',
  answerDiversityGuard: 'NATIVELY_ANSWER_DIVERSITY_GUARD',
  meetingMemoryV2: 'NATIVELY_MEETING_MEMORY_V2',
  globalSearchV2: 'NATIVELY_GLOBAL_SEARCH_V2',
  inMeetingSearchV2: 'NATIVELY_IN_MEETING_SEARCH_V2',
  lectureIntelligenceV2: 'NATIVELY_LECTURE_INTELLIGENCE_V2',
  diagramIntelligence: 'NATIVELY_DIAGRAM_INTELLIGENCE',
  hindsightMemory: 'NATIVELY_HINDSIGHT_MEMORY',
  hindsightLiveRecall: 'NATIVELY_HINDSIGHT_LIVE_RECALL',
  hindsightPostMeetingRetain: 'NATIVELY_HINDSIGHT_POST_MEETING_RETAIN',
  trace: 'NATIVELY_INTELLIGENCE_TRACE',
  durableMemoryWindow: 'NATIVELY_DURABLE_MEMORY_WINDOW',
  contextOsEnabled: 'NATIVELY_CONTEXT_OS',
  contextOsManualChatEnabled: 'NATIVELY_CONTEXT_OS_MANUAL_CHAT',
  contextOsWtaEnabled: 'NATIVELY_CONTEXT_OS_WTA',
  contextOsRecapFollowupEnabled: 'NATIVELY_CONTEXT_OS_RECAP_FOLLOWUP',
  contextOsEvidencePackEnabled: 'NATIVELY_CONTEXT_OS_EVIDENCE_PACK',
  contextOsMemorySafetyEnabled: 'NATIVELY_CONTEXT_OS_MEMORY_SAFETY',
};

const EXTRA_FLAG_ENV = [
  'NATIVELY_MEETING_SUMMARY_V3',
  'NATIVELY_MEETING_MODE_AUTODETECT',
  'NATIVELY_FOLLOWUP_DRAFT_V2',
  'NATIVELY_SPEAKER_LABELS_V1',
  'NATIVELY_MEETING_SUMMARY_LLM_POLISH',
  'NATIVELY_SPEAKER_DIARIZATION_V1',
  'NATIVELY_RAG_CONFIDENCE_GATE', 'NATIVELY_RAG_LOCAL_RERANK', 'NATIVELY_RAG_RRF_FUSION', 'NATIVELY_RAG_SPECULATIVE_RERANK',
  'NATIVELY_OKF_KNOWLEDGE_PACKS', 'NATIVELY_OKF_MARKDOWN_EXPORT', 'NATIVELY_OKF_HYBRID_RETRIEVAL',
  'NATIVELY_OKF_GRAPH_EXPANSION', 'NATIVELY_OKF_KNOWLEDGE_UI', 'NATIVELY_OKF_USER_EDITABLE_CARDS',
  'NATIVELY_OKF_PROFILE_PACKS', 'NATIVELY_OKF_PROFILE_HYBRID_RETRIEVAL', 'NATIVELY_OKF_PROFILE_MARKDOWN_EXPORT',
  'NATIVELY_OKF_PROFILE_GRAPH_EXPANSION', 'NATIVELY_OKF_PROFILE_KNOWLEDGE_UI',
  'NATIVELY_DOC_GROUNDED_STRICT_ISOLATION', 'NATIVELY_DOC_GROUNDED_FALSE_REFUSAL_REPAIR',
  'NATIVELY_JIT_FINAL_ANSWER_ENFORCED',
];

function clearAll() {
  for (const env of [...Object.values(FLAG_ENV), ...EXTRA_FLAG_ENV]) delete process.env[env];
  __resetIntelligenceFlagsCache();
}

describe('Rollout — disabled mode (default = old behavior)', () => {
  beforeEach(clearAll);
  afterEach(clearAll);

  test('all rollout flags resolve to their documented defaults', () => {
    const snap = intelligenceFlagSnapshot();
    for (const [key, val] of Object.entries(snap)) {
      assert.equal(val, expectedDefault(key), `flag ${key} default mismatch`);
    }
  });

  test('LongTermMemoryService.fromFlags is Noop when hindsight_memory is OFF', () => {
    const svc = LongTermMemoryService.fromFlags({ hindsight: { baseUrl: 'http://localhost:8888' } });
    assert.equal(svc.enabled, false);
    assert.equal(svc.providerName, 'noop');
  });
});

describe('Rollout — enabled mode (per-flag, independent)', () => {
  beforeEach(clearAll);
  afterEach(clearAll);

  test('each flag can be enabled independently via env without changing sibling defaults', () => {
    for (const [key, env] of Object.entries(FLAG_ENV)) {
      clearAll();
      process.env[env] = 'on';
      __resetIntelligenceFlagsCache();
      assert.equal(isIntelligenceFlagEnabled(key), true, `${key} should enable via ${env}`);
      const others = Object.keys(FLAG_ENV).filter((k) => k !== key);
      for (const other of others) {
        assert.equal(
          isIntelligenceFlagEnabled(other),
          expectedDefault(other),
          `${other} must retain its documented default when only ${key} is overridden`,
        );
      }
    }
  });

  test('the production-default Context OS core has an explicit per-surface kill switch', () => {
    process.env.NATIVELY_CONTEXT_OS_MANUAL_CHAT = 'off';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceFlagEnabled('contextOsEnabled'), true, 'umbrella default remains on');
    assert.equal(isIntelligenceFlagEnabled('contextOsManualChatEnabled'), false, 'manual surface is disabled');
    assert.equal(isIntelligenceFlagEnabled('contextOsWtaEnabled'), true, 'WTA surface default is unaffected');
  });

  test('the recommended rollout order is all independently gated (no hard coupling)', () => {
    // Enable the first few in the spec's recommended order; later ones stay off.
    process.env.NATIVELY_INTELLIGENCE_TRACE = 'on';
    process.env.NATIVELY_PROFILE_TREE_V2 = 'on';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceFlagEnabled('trace'), true);
    assert.equal(isIntelligenceFlagEnabled('profileTreeV2'), true);
    assert.equal(isIntelligenceFlagEnabled('hindsightLiveRecall'), false, 'last-to-enable stays off');
  });
});

describe('Rollout — instant rollback', () => {
  beforeEach(clearAll);
  afterEach(clearAll);

  test('an explicit OFF overrides everything (instant kill)', () => {
    process.env.NATIVELY_DIAGRAM_INTELLIGENCE = 'off';
    __resetIntelligenceFlagsCache();
    assert.equal(isIntelligenceFlagEnabled('diagramIntelligence'), false);
  });
});
