// electron/intelligence/intelligenceFlags.ts
//
// Central feature-flag module for the Natively Intelligence OS consolidation
// (spec Phase 15). Follows the EXACT convention already established by
// profileGroundingV2.ts / liveSessionMemoryConfig.ts / verificationEnabled.ts:
//   • read process.env.NATIVELY_* first, then SettingsManager opt-in,
//   • read DEFENSIVELY (never throw — settings may be unavailable in headless
//     benchmarks / tests / early boot),
//   • expose a __reset*Cache() hook so a test can change env mid-process.
//
// ROLLOUT POSTURE (release 2026-06-12): every flag here is ADDITIVE and OFF by
// default. The Intelligence OS facades (ProfileTreeService, LiveTranscriptBrain,
// ContextRouter) are a canonical READ/DECISION layer that sits BESIDE the
// existing, benchmark-green answer paths — turning a flag on never changes an
// answer unless a caller is also wired to consult the facade.
//
// CORRECTED 2026-08-05 (settings-surface audit): this header used to claim
// `durableMemoryWindow` was "the only flag that can change LIVE behavior". That
// is false and has been for some time. IntelligenceEngine now calls
// SessionTracker.getDurableContext() UNCONDITIONALLY for the long-range memory
// window (see IntelligenceEngine.ts's "correctness always uses the durable
// source for long windows" comment) — durable recall ships for everyone, flag or
// not. The flag's only remaining reader is LiveTranscriptBrain.getMemoryWindow(),
// a facade method with no production callers. It is therefore NOT a user-facing
// control and has been removed from the Settings UI; do not re-expose it without
// first giving it a real call site.
//
// Decision precedence per flag (highest first):
//   1. env override on/off   → that value
//   2. settings opt-in       → that value
//   3. default               → the flag's documented default
//
// Privacy: this module only reads config — it never touches resume / JD /
// transcript content. Flags are checked ONCE PER ANSWER (not per token), and each
// check is a process.env read (+ a SettingsManager.get only when no env override is
// set). That's cheap enough for that cadence; there is deliberately no cache (see
// readEnvOverride for why a cache would be wrong under esbuild inline-bundling).

export type SourceOwnerEnforcementStage = 'off' | 'observe' | 'soft_block' | 'enforce';

export type IntelligenceFlagKey =
  // Observe-only structured per-answer trace + context-inclusion report (Phase 3/12/13).
  | 'trace'
  // Point the live long-range follow-up memory at the DURABLE transcript store
  // (fullTranscript) instead of the 120s-evicted contextItems window. Fixes the
  // verified "2h window silently capped to 120s" bug. Default OFF → current path.
  | 'durableMemoryWindow'
  // ── Full Intelligence OS rollout set (Phase 3). Every entry default OFF so the
  //    current behavior is preserved until a caller is wired AND the flag is on.
  | 'profileTreeV2'                // Phase 4 — route identity through ProfileTreeService
  | 'contextRouterV2'              // Phase 6 — consult the consolidated ContextRouter
  | 'liveTranscriptBrain'          // Phase 7 — consult LiveTranscriptBrain
  | 'questionLedgerShadow'         // WTA audit Phase 2 — QuestionLedger shadow/parity (observe-only)
  | 'wtaClauseCoverageRepair'      // WTA audit Part 11 — focused append-only repair for uncovered clauses
  | 'promptAssemblerV2'            // Phase 9
  | 'answerDiversityGuard'         // Phase 5 — wire AnswerDiversityGuard into delivery
  | 'meetingMemoryV2'              // Phase 10
  | 'meetingSummaryV3'             // Chunked/schema-v3 post-meeting notes
  | 'meetingModeAutoDetect'        // Meeting Notes V3 — detect mode from transcript/calendar
  | 'followUpDraftV2'              // Meeting Notes V3 — LLM-based follow-up draft generator
  | 'speakerLabelsV1'             // Meeting Notes V3 — editable speaker labels
  | 'meetingSummaryLlmPolish'      // Meeting Notes V3 — constrained LLM polish of the Summary
  | 'meetingNotesLeanExtraction'   // Meeting Notes V3 — lean extraction reply (fewer output tokens)
  | 'meetingNotesMergedPolish'     // Meeting Notes V3 — overview + Summary + title in one call
  | 'meetingNotesLargeChunks'      // Meeting Notes V3 — larger chunks when the user's own capable model writes the notes
  | 'speakerDiarizationV1'         // Meeting Notes V3 — provider (Deepgram) diarization, opt-in
  | 'globalSearchV2'               // Phase 11
  | 'inMeetingSearchV2'            // Phase 12
  | 'conversationMemoryV2'         // Phase 13 (same-session follow-ups)
  // Multi-turn chat history on the V3 (default) chat path. OFF reverts to the
  // pre-2026-08-29 behaviour: ONE turn, answer capped at 280 chars.
  | 'chatHistoryMultiTurn'
  | 'lectureIntelligenceV2'        // Phase 14
  | 'diagramIntelligence'          // Phase 15
  // System-design diagram artifacts (2026-10-01). ONE switch for both halves:
  // the diagram contract in the answer prompt AND the Mermaid renderer. Off =
  // ordinary answers, and a ```mermaid block shows as a plain code block (its
  // source stays readable and copyable). Deliberately NOT `diagramIntelligence`:
  // that flag gates the deterministic lecture extractor behind `diagram:generate`,
  // whose only UI caller was removed 2026-09-25 — reusing it would have shipped
  // this feature silently off.
  | 'systemDesignDiagrams'
  | 'hindsightMemory'              // Phase 16 — long-term memory provider on at all
  | 'hindsightLiveRecall'          // Phase 16 — last to enable (live recall in answers)
  | 'hindsightPostMeetingRetain'   // Phase 16 — async retain after meetings/lectures
  // ── Smart Retrieval / confidence-gated rerank (large-doc RAG) ───────────
  // Phase 0 — OBSERVE ONLY. Computes a per-query retrieval-confidence signal
  // from the existing combined-score distribution and emits `rag_confidence`
  // telemetry. Changes NO answer and NO retrieved context — it only measures
  // how often a low-confidence gate would fire, so the thresholds for the
  // (later) local-reranker escalation can be tuned from real traffic first.
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override — no packaged-build field validation was run; see the FLAGS
  // registry entry below for the full tradeoff note).
  | 'ragConfidenceGate'
  // Phase 1 — local cross-encoder rerank escalation. When the confidence gate
  // trips on a MANUAL/typed/follow-up query (looser latency than a live
  // transcript turn), widen the candidate pool and re-order it with an
  // on-device bge-reranker. Requires ragConfidenceGate to also be
  // on (the gate provides the trip signal). No-ops if the model can't load
  // (e.g. not bundled in a packaged build) → falls through to today's top-K.
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override — see the FLAGS registry entry below).
  | 'ragLocalRerank'
  // Phase 2 — Reciprocal Rank Fusion across the heterogeneous retrieval
  // sources (modes RAG + Profile Tree + Hindsight). Merges each source's
  // RANKED list by rank position (scale-agnostic — Hindsight 0.8.2 returns no
  // score), so a unified confidence can be computed over the merged set
  // ("RAG missed but Hindsight has it" no longer looks like a global miss).
  // Default OFF. The fusion module is pure + additive; no live path consumes it
  // until a consumer is wired in a follow-up.
  | 'ragRrfFusion'
  // Phase 3 — allow the local rerank escalation on the LIVE transcript path
  // (not just manual/follow-up). Safe by construction: the reranker is
  // PREWARMED at mode activation so it's never cold, and the rerank runs inside
  // the existing raceWithBudget(1500ms) retrieval envelope — if it ever
  // overruns, the race already falls through to the non-reranked block, so
  // first-token latency can never regress. Requires ragLocalRerank
  // (the reranker itself) to also be on. Promoted to unconditional `true` in
  // production (2026-08-30, user-directed override) WITHOUT the packaged-
  // build ONNX-pressure soak test this flag's own history called for — see
  // the FLAGS registry entry below. Highest-risk promotion in this batch.
  | 'ragSpeculativeRerank'
  // Extension-provided rerankers. When ON, an enabled reranker extension
  // REPLACES the built-in LocalReranker at the single rerank seam rather than
  // running beside it — there is one rerank stage, one budget and one fallback.
  // Default OFF: no extension ships enabled, and the built-in stage is what
  // users have today.
  | 'extensionRerankers'
  // ── OKF Hybrid Knowledge System (2026-07-01 autopilot build) ─────────────
  // Generate OKF-compatible (Open Knowledge Format v0.1) "Knowledge Packs"
  // from uploaded reference files — source-attributed concept cards layered
  // ON TOP of (never replacing) the existing chunk-retrieval pipeline.
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override — see the FLAGS registry entry below).
  | 'okfKnowledgePacks'
  // Export a generated Knowledge Pack as a real OKF v0.1 Markdown bundle
  // (index.md/log.md/concept files). Promoted to unconditional `true`
  // (2026-08-30, user-directed override) — low risk: an explicit user export
  // action, never fed back into retrieval or generation.
  | 'okfMarkdownExport'
  // Use OKF cards (in addition to raw chunks) in document-grounded retrieval
  // and prompt assembly. Promoted to unconditional `true` in production
  // (2026-08-30, user-directed override — see the FLAGS registry entry below;
  // the 19-question benchmark's own end-to-end green-in-production bar was
  // not independently re-verified before this promotion).
  | 'okfHybridRetrieval'
  // Entity/relation graph layer derived from OKF cards (Phase 4). Default OFF
  // everywhere until Phase 4 ships.
  | 'okfGraphExpansion'
  // Knowledge Pack inspector UI (Phase 5). Default OFF until the UI ships.
  | 'okfKnowledgeUi'
  // Allow users to edit/approve/reject generated cards (Phase 6). Default OFF
  // until the edit/approval flow ships.
  | 'okfUserEditableCards'
  // ── OKF Profile Intelligence upgrade (2026-07-02 autopilot build) ────────
  // Generate an OKF-compatible Knowledge Pack (candidate profile + target job +
  // AOT interview artifacts) from the structured resume/JD on ingest — layered
  // ON TOP of (never replacing) the deterministic fast path, structured-JSON
  // grounding, and context_nodes vector store. PROFILE packs are PII and obey
  // profileContextPolicy; they are FORBIDDEN in document-grounded custom modes.
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override — see the FLAGS registry entry below). This path has, per
  // contracts/flag.ts's header, never executed inside a shipped build before
  // this change; there is no packaged-build evidence it works end-to-end.
  | 'okfProfilePacks'
  // Use profile OKF cards (in addition to context_nodes) in answer evidence.
  // Fail-closed: contributes nothing without an explicit AnswerPlan/route that
  // allows profile context. Promoted to unconditional `true` in production
  // (2026-08-30, user-directed override — see the FLAGS registry entry below).
  | 'okfProfileHybridRetrieval'
  // Allow a profile Knowledge Pack to be exported as an OKF v0.1 Markdown
  // bundle (explicit user action only). Promoted to unconditional `true`
  // (2026-08-30, user-directed override) — same low-risk reasoning as
  // okfMarkdownExport above.
  | 'okfProfileMarkdownExport'
  // Typed relation graph derived from profile cards (Phase 4). Default OFF.
  | 'okfProfileGraphExpansion'
  // Profile Knowledge Pack inspector UI (Phase 5). Default OFF until UI ships.
  | 'okfProfileKnowledgeUi'
  // Document-grounded custom modes must NEVER let Hindsight/profile/general
  // knowledge override uploaded document evidence. Default ON everywhere —
  // this is a safety isolation gate, not an experimental feature.
  | 'docGroundedStrictIsolation'
  // Attempt a single bounded repair when the model issues a false refusal
  // ("I could not find that...") despite strong retrieved evidence existing.
  // Default ON everywhere — see SYSTEM_REFUSAL_RE / isFalseRefusal in
  // ipcHandlers.ts. Turning this OFF reverts to the prior log-only behavior.
  | 'docGroundedFalseRefusalRepair'
  // Custom-Mode Source Isolation (2026-07-06, hardening/v2.7.0): when ON, the
  // SourceArbiter enforces the CustomModeExecutionContract at every layer
  // (retrieval, prompt, validator, regen, SessionTracker write). When OFF,
  // the arbiter logs the resolved contract as telemetry but does NOT block
  // any path. Phase 4 ships the arbiter in observe-only mode (default OFF);
  // Phase H flips this ON after we've collected telemetry confirming the
  // contract is correctly built for every modeKind × answerType combination.
  | 'customModeSourceEnforcement'
  // Full-JIT final-answer law (2026-07-07, JD/Resume JIT pipeline fix). When ON,
  // AOT-precomputed intro/identity/greeting text is demoted to EVIDENCE (a
  // <candidate_identity_fact> context block) and the provider generates the
  // user-visible final answer — instead of the AOT string being emitted verbatim.
  // Default ON (the full-JIT policy is the intended behavior); flip OFF to
  // restore the legacy AOT-emit fast paths if a latency/behavior regression is
  // found in the field.
  | 'jitFinalAnswerEnforced'
  // ── Context OS / Source Authority Kernel (2026-07-10) ────────────────────
  // See docs/context-os/. Umbrella: nothing Context OS runs without this.
  | 'contextOsEnabled'
  // Per-surface wiring gates (each also requires contextOsEnabled).
  | 'contextOsManualChatEnabled'
  | 'contextOsWtaEnabled'
  | 'contextOsRecapFollowupEnabled'
  // Build + trace the typed EvidencePack alongside legacy retrieval.
  | 'contextOsEvidencePackEnabled'
  // Memory safety: assistant-claim extraction + validated-claim reuse gates.
  // Gates nothing since 2026-12-25: the claims it stored were never read.
  | 'contextOsMemorySafetyEnabled'
  // Enforce capability-scoped retrieval (block, not just log, forbidden fetches).
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override) WITHOUT the telemetry validation the Phase 7 incident report
  // required before a production rollout — see the FLAGS registry entry
  // below. This is a REAL enforcement gate: it can turn an answer into a
  // refusal.
  | 'contextOsEnforceSourceCapabilities'
  // Property-aware evidence validation gates generation (refuse on mismatch).
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override) — same caveat as contextOsEnforceSourceCapabilities above: a
  // REAL enforcement gate, no real-traffic false-refusal-rate validation.
  | 'contextOsPropertyValidation'
  // Coordinate evidence from multiple explicitly-authorized source families.
  // Promoted to unconditional `true` in production (2026-08-30, SEPARATE
  // user-directed override, same batch as the two flags above) — a real
  // evidence-handling change, no packaged-build/real-traffic validation.
  | 'contextOsMultiFamilyEvidenceEnabled'
  // ── Answer-relevance semantic guard (campaign2 longsession, 2026-07-19) ──
  // Live-fires ONE bounded regeneration when a local zero-shot NLI check
  // (AnswerRelevanceChecker.ts) flags an answer as not addressing the
  // question — targets the free-form no-content-hallucination family. Default
  // OFF (observe-only): validation run-032 found the classifier's confidence
  // scores for REAL, on-topic answers in the live multi-turn transcript
  // context (observed range ~0.0002-0.09) overlap almost entirely with the
  // synthetic single-turn tuning corpus's known-bad range (~0.0-0.224) — no
  // threshold separates them on real traffic, and a live-reproduced case
  // (press A1, run-032) showed the guard actively made a correct answer
  // WORSE by regenerating it. When OFF, `checkAnswerRelevance` still runs and
  // its verdict is still traced (`answer_relevance_discard`/`_would_fire`)
  // so real production score distributions can be collected before this is
  // re-enabled — mirrors the `ragConfidenceGate` observe-only precedent.
  | 'answerRelevanceGuardLive'
  // ── REMOVED 2026-08-05 (settings-surface audit) ──────────────────────────
  // `turnIdentityV2`, `canonicalTurnManualChat`, `assistantClaimsEnforcement`
  // and `modePolicyShadowObservation` were deleted here. Each was documented
  // as shadow-wired into ipcHandlers.ts; none of that wiring ever landed —
  // the flags had ZERO references outside this registry, and the three
  // source-pinned tests that asserted the wiring existed
  // (CanonicalTurnManualChatShadowWiring / ModePolicyShadowWiring /
  // GuardSiteAttemptParity) were failing on `main` for exactly that reason.
  // The modules they were meant to gate (turnIdentity.ts, resolveCanonicalTurn.ts,
  // modePolicy.ts, assistantClaimsPrecedenceCheck.ts) are still present and
  // still unit-tested standalone; re-add a flag WITH its call site when one
  // is actually wired, rather than shipping a user-visible toggle for it first.
  // ── Atomic JD profile-pack generation (Phase 6 Slice 5, context-rebuild) ─
  // KnowledgeOrchestrator.ingestDocument's JD branch fires
  // aotPipeline.runForJD(...).then(...) without awaiting it, then returns
  // {success:true} immediately — a real race (Ingestion Audit §A.6.3): the
  // IPC caller sees success before the JD OKF profile pack (gap analysis,
  // negotiation script, mock questions, culture mapping, then
  // _generateProfileOkfPack('jd')) has been generated. Closing this fully
  // means awaiting the AOT pipeline before ingestDocument returns for a JD —
  // a genuine, user-facing slower upload-ack (AOT runs real LLM calls), not
  // a free fix like the resume branch's setImmediate removal. See
  // 05_MIGRATION_PLAN.md's Slice 5 STATUS note. Promoted to unconditional
  // `true` in production (2026-08-30, user-directed override): this is the
  // "documented promotion decision" the plan called for, but it ships the
  // slower-upload-ack tradeoff to every user, not just dev/test.
  | 'atomicJdProfilePackGeneration'
  // ── Pronoun-regex shadow observation (Phase 6 Slice 4 item 2, follow-up
  // pass, context-rebuild) ──────────────────────────────────────────────
  // KnowledgeOrchestrator.processQuestion's pronoun-presence gate
  // (isGenericKnowledgeQuestion/CANDIDATE_FRAMING_REGEX) is the confirmed
  // root cause (RC2, live-reproduced 4/4) of a 3-way retrieval fork for
  // the same answerType/contractHash. Retiring it as the live decision-
  // maker is a genuinely consequential deletion of a currently-LIVE gate
  // with real user traffic — correctly deferred pending a live-trace
  // campaign per 05_MIGRATION_PLAN.md's Slice 4 STATUS note. This flag
  // gates a SHADOW-ONLY observation (mirrors the CanonicalTurnV2 shadow-
  // wiring precedent in ipcHandlers.ts for Slice 3): on every real
  // processQuestion() call, additionally compute isLayerAllowed(plan,
  // 'resume') and log agreement/divergence against the legacy gate's own
  // decision — a pure side-channel trace, zero change to
  // processQuestion's return value. Exists so a future promotion decision
  // on retiring the legacy gate is evidence-based (real traffic, not this
  // pass's synthetic corpus). Promoted to unconditional `true` (2026-08-30,
  // dev/prod parity audit): shadow-only means zero risk to running it
  // everywhere, so there's no reason this flag stayed dev/test-only.
  | 'pronounRegexShadowObservation'
  // ── Impossible-evidence-state gate, Stage 0 shadow (answer-pipeline-
  // rebuild Phase 2, docs/answer-pipeline-rebuild/03_EVIDENCEPACK_DESIGN.md)
  // ──────────────────────────────────────────────────────────────────────
  // The manual-chat-no-mode path's evidence-selection ALREADY produces a
  // typed EvidencePack when profile capabilities are granted
  // (ProfileEvidenceService.retrieveEvidence, gated by contextOsEvidencePackEnabled)
  // — but nothing validates the pack against `profileContextPolicy` before
  // the prompt is built. RC-9 (live-confirmed, 2026-07-27) is the concrete
  // failure this closes: a misclassified `unknown_answer`/`allowed` turn
  // gets profile capability granted and consulted with no relevance check,
  // 100% deterministic leak. This flag gates a SHADOW-ONLY validator
  // (checkImpossibleEvidenceState in evidencePackValidation.ts): for every
  // manual-chat-no-mode turn where a TurnContextContract was built, run the
  // typed pack through the forbidden-direction checks only (profile item
  // present when profileContextPolicy==='forbidden'; an 'allowed'-policy
  // profile item with no requestedProperty-tied reasonIncluded) and log
  // agreement/divergence — ZERO change to the prompt, the pack, or any
  // return value. The design's own asymmetric-staging analysis is why
  // required-direction enforcement (a genuinely different, higher-risk
  // check) is explicitly OUT of scope for this flag: RC-8 (also live-
  // confirmed the same day) shows a required-direction false-positive turns
  // a fixable heuristic bug into a permanent structural refusal if enforced
  // before its own dedicated shadow period. Promoted to unconditional `true`
  // (2026-08-30, dev/prod parity audit) — shadow-only means zero risk to
  // running it everywhere. NOTE: contextOsImpossibleStateGateEnforceForbidden
  // (Stage 1, below) — the REAL behavior change — was LATER ALSO promoted to
  // `true` (2026-08-30, separate user-directed override) WITHOUT the shadow
  // period this design's own risk analysis called for first. See that flag's
  // comment below for the specific risk this carries.
  | 'contextOsImpossibleStateGateShadow'
  // ── Impossible-evidence-state gate, Stage 1 enforcement (answer-pipeline-
  // rebuild Phase 2, docs/answer-pipeline-rebuild/03_EVIDENCEPACK_DESIGN.md)
  // ──────────────────────────────────────────────────────────────────────
  // The first REAL behavior change in the design's asymmetric rollout —
  // separate flag from contextOsImpossibleStateGateShadow (Stage 0,
  // observation-only) since this stage actually narrows what the legacy
  // fast path injects. Mirrors _contractAllowsProfile's established pattern
  // in ipcHandlers.ts (ANDed into sourceOwnershipAllowsProfile, so it can
  // only narrow the legacy decision, never widen it — leak-safe by
  // construction) and fails OPEN on any internal error (a gate failure must
  // never break chat). Forbidden-direction ONLY (checks #1/#2) — the design
  // doc's own risk analysis is why required-direction enforcement must wait:
  // RC-8 (a real, live false-refusal bug from the same session this gate
  // was designed in) shows that direction is unsafe to enforce before its
  // own dedicated shadow period. NOTE (corrected 2026-07-28, code-review
  // finding): checkImpossibleEvidenceState DOES now flag 'required'-policy
  // packs too (check #3, added for Stage 2's shadow observation) — this
  // flag's enforcement gate stays safe not because the function never
  // flags required, but because its enforceableViolations filter matches
  // ONLY the forbidden-direction violation code by name. See that filter's
  // own comment in ipcHandlers.ts before ever widening it.
  // Promoted to unconditional `true` in production (2026-08-30, user-directed
  // override): this skips the dedicated shadow-observation period this
  // design's own risk analysis said was required before enabling the REAL
  // (narrowing) behavior change — a false-positive here can turn a fixable
  // heuristic bug into a permanent structural refusal for a real user. No
  // real-traffic validation of this gate's false-positive rate exists.
  | 'contextOsImpossibleStateGateEnforceForbidden'
  // ── Prompt System v2 (2026-08-01) ─────────────────────────────────────────
  // One provider-neutral composer (electron/llm/promptSystem.ts) replaces the
  // legacy UNIVERSAL_*/TINY_*/GROQ_*/OPENAI_*/CLAUDE_* constants and the
  // ## ACTIVE MODE template suffix on every legacy-prompt surface (the
  // Context-Intelligence-V3-null fallback plus the surfaces V3 never adopted:
  // followup, follow-up questions, recap, code hint, title, summary JSON,
  // follow-up email). Default OFF everywhere — flag-off behavior is
  // byte-for-byte the legacy constants. Rollout: enable per the mode-by-mode
  // order in the migration notes; the legacy constants are removable only
  // after this flag has been default-ON through a full release cycle.
  | 'promptSystemV2'
  // ── WTA governance yields to a V3-composed turn (2026-08-28) ──────────────
  // `LLMHelper.ts` guards Context OS pack governance on `!v3OwnedTurn` — when
  // V3 has already composed the turn, the legacy governance must not also run.
  // `WhatToAnswerLLM`'s in-file copy of that gate never got the term, so on the
  // live-audio path a V3 turn with real evidence could still hit
  // `refuse_insufficient_evidence` in the legacy pack and hard-return a canned
  // refusal BEFORE any model call — while manual chat, which sets
  // `v3Owned: true`, answered the same question normally. That asymmetry is the
  // reported "works typed, refuses on audio" bug.
  //
  // Default ON: this restores the invariant LLMHelper already enforces, and a
  // literal default (never isInternalDevTestContext) so dev, test and
  // production resolve it identically — the F5 split that let composePrompt be
  // built, tested and never executed for a user.
  //
  // Flag OFF is byte-for-byte the pre-2026-08-28 behaviour, including for
  // LEGACY (non-V3) WTA turns, which keep governance in BOTH positions: the new
  // term only fires when `requestSnapshot.v3Prompt` is present, and a legacy
  // turn has none.
  //
  // See docs/retrieval-handoff/02-WTA-VS-MANUAL.md §3b.
  | 'wtaGovernanceYieldsToV3'
  // ── The doc-grounded validator checks the block that was SENT (2026-08-28) ──
  // The post-stream validator re-ran a separate LEGACY retrieval and judged the
  // streamed answer against it. Under V3 the answer was grounded in V3's
  // evidence — a different set — so a correct answer could be overwritten with
  // "I could not find that in the retrieved sections of the document." by a
  // witness who was not in the room. With this ON, a V3-composed turn is
  // validated against `v3Prompt.evidenceBlock`, and a V3 turn that carried no
  // evidence is not doc-validated at all (there is nothing it could have been
  // grounded in, and the composer already shaped the answer around that).
  //
  // This is deliberately NOT a blanket V3 exemption: V3 is the default path, so
  // exempting it would retire the zero-fabrication guard for nearly every WTA
  // turn. `computeEvidenceCoverage` still has the final word.
  //
  // Default ON via a literal, never isInternalDevTestContext.
  // See docs/retrieval-handoff/01-ROOT-CAUSES.md RC7(b).
  | 'docGroundedValidatorUsesSentEvidence'
  // ── Provider Performance Profile (docs/PROVIDER_PERFORMANCE_PROFILE_ARCHITECTURE.md)
  //
  // Staged deliberately (Phase 28/29): each flag turns on ONE consumer of the
  // profile, and every one of them is independently revertible to the shipped
  // constant. The evidence layer is separated from the things that act on it so
  // that collecting data is never the same decision as changing a deadline.
  //
  // Observe-only. Records TTFT, inter-chunk gaps and termination reasons into
  // the profile store. Changes NO deadline and NO answer. Default ON because it
  // is the input everything else needs and it cannot alter behaviour — the
  // observer is wrapped in its own try and the driver ignores its result.
  | 'providerPerformanceProfile'
  // Derive the inter-token STALL guard from observed healthy gaps instead of the
  // flat LIVE_INTER_TOKEN_STALL_MS. Default ON.
  //
  // It IS a real behaviour change, and these are the guards that make it a safe
  // one. The value is clamped to [2500, 8000] — it can never exceed today's
  // constant, so no stream waits LONGER than it does now. Narrowing needs 5
  // healthy streams, each of which must have contained at least 3 chunk
  // intervals, and the input is a decaying MAXIMUM, so one genuine multi-second
  // pause widens the guard immediately and ages out slowly. The `local` route is
  // excluded entirely (STREAM_IDLE_ADAPTIVE_ROUTES) because an on-device model
  // competing for the machine's own GPU can stall for reasons a hosted one
  // cannot. And when it does fire, the partial answer is KEPT — unlike a TTFT
  // deadline, which discards the turn.
  | 'adaptiveStreamIdle'
  // Let the profile move the first-token ceiling on routes the route table marks
  // adaptive (today: user endpoints only). Default ON.
  //
  // Safe by construction rather than by tuning: this filter may only WIDEN what
  // the shipped route table produced (see adaptiveTtftCeilingMs), so the worst
  // case is that a slow gateway gets more room than it does today — which is the
  // direction every defect in this area has needed.
  | 'adaptiveTtft'
  // Surface calibration/performance state in Settings and in the diagnostics
  // dump. Read-only; no request behaviour attached. Default ON.
  | 'providerPerformanceDiagnostics'
  // ── The two BILLABLE flags. Default OFF, and that asymmetry against the four
  //    above is the point: those cannot spend anything, these can. Phase 21 is
  //    marked mandatory in a way Phase 5 is not, so the tie breaks toward
  //    spending nothing until a human asks.
  //
  // Runs the 4K/12K/32K ladder through the real production request path. Manual
  // trigger only — no provider-add hook, no launch hook, no staleness auto-run.
  | 'calibration'
  // Sends ONE 8x8 PNG to establish vision capability. A timeout NEVER yields
  // UNSUPPORTED (rule 16); only an explicit provider rejection does.
  | 'capabilityProbe'
  // Widen-only connect timeout. Its own flag rather than riding on
  // `adaptiveTtft`: those are two unrelated decisions, and coupling them meant
  // disabling the first-token ceiling silently disabled connect widening too.
  | 'adaptiveConnectTimeout'
  // Downgrade the image-optimisation preset when a vision turn is predicted to
  // blow its urgency budget. Default OFF — the only adaptive consumer that
  // visibly DEGRADES output rather than being bounded so ON is safer or equal.
  | 'adaptiveImageQuality';

interface FlagSpec {
  /** env var name (NATIVELY_* convention). */
  env: string;
  /** SettingsManager key for a UI/persisted opt-in. */
  setting: string;
  /**
   * When true, the flag is PERMANENTLY ON (no user-facing toggle) and the
   * SettingsManager override for `setting` is never consulted — a stale
   * persisted value from when this flag WAS toggleable (on either side) is
   * inert and can never re-surface. Only the env var and `default` still
   * apply. Use this when retiring a settings-UI row for a flag that graduates
   * to "just how the product works": flip this on and delete the UI entry,
   * do NOT touch anyone's settings.json — that's what makes the retirement
   * safe for users who already persisted the old value.
   *
   * The env var remains the operator kill-switch — deliberately NOT
   * suppressed by this field — so the flag can still be forced off in the
   * field without a release even after its UI is gone.
   */
  settingIgnored?: boolean;
  /**
   * Default when neither env nor settings decide. A plain `boolean` for a
   * fixed default; a thunk (`() => boolean`) for a CONTEXT-DEPENDENT default
   * (e.g. `isInternalDevTestContext`) that must be re-evaluated on every read
   * — NOT computed once when the `FLAGS` object literal is constructed at
   * module load. A thunk baked into a plain boolean at module-load time
   * freezes whatever `NODE_ENV`/`BENCHMARK_MODEL` happened to be set at
   * import time, so a test (or a benchmark harness importing before its env
   * setup) can never observe a context change — the same class of drift as
   * the flag-parity bug this module's `assertVerificationFlagsOrThrow` exists
   * to catch (2026-07-14 real-app source-switch repair). Resolve with
   * `resolveFlagDefault`, never read `.default` directly.
   */
  default: boolean | (() => boolean);
}

/** Resolve a FlagSpec's default, evaluating a thunk lazily on every call. */
function resolveFlagDefault(spec: FlagSpec): boolean {
  return typeof spec.default === 'function' ? spec.default() : spec.default;
}

/** Is this an internal/dev/test/benchmark context (used for OKF default-ON gating)? */
function isInternalDevTestContext(): boolean {
  try {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') return true;
    if (process.env.BENCHMARK_MODEL) return true;
    if (process.env.NATIVELY_INTERNAL === '1' || process.env.NATIVELY_DEV === '1') return true;
  } catch { /* default false */ }
  return false;
}

const FLAGS: Record<IntelligenceFlagKey, FlagSpec> = {
  trace: {
    env: 'NATIVELY_INTELLIGENCE_TRACE',
    setting: 'intelligenceTraceEnabled',
    default: false,
  },
  durableMemoryWindow: {
    env: 'NATIVELY_DURABLE_MEMORY_WINDOW',
    setting: 'intelligenceDurableMemoryWindow',
    default: false,
  },
  profileTreeV2: { env: 'NATIVELY_PROFILE_TREE_V2', setting: 'profileTreeV2Enabled', default: false },
  contextRouterV2: { env: 'NATIVELY_CONTEXT_ROUTER_V2', setting: 'contextRouterV2Enabled', default: false },
  liveTranscriptBrain: { env: 'NATIVELY_LIVE_TRANSCRIPT_BRAIN', setting: 'liveTranscriptBrainEnabled', default: false },
  questionLedgerShadow: { env: 'NATIVELY_QUESTION_LEDGER_SHADOW', setting: 'questionLedgerShadowEnabled', default: false },
  wtaClauseCoverageRepair: { env: 'NATIVELY_WTA_CLAUSE_COVERAGE_REPAIR', setting: 'wtaClauseCoverageRepairEnabled', default: false },
  promptAssemblerV2: { env: 'NATIVELY_PROMPT_ASSEMBLER_V2', setting: 'promptAssemblerV2Enabled', default: false },
  answerDiversityGuard: { env: 'NATIVELY_ANSWER_DIVERSITY_GUARD', setting: 'answerDiversityGuardEnabled', default: false },
  meetingMemoryV2: { env: 'NATIVELY_MEETING_MEMORY_V2', setting: 'meetingMemoryV2Enabled', default: false },
  // Meeting Notes V3 is now the UNCONDITIONAL default (product decision 2026-08-25) —
  // the experimental settings toggle has been removed. `settingIgnored: true` means a
  // stale persisted `meetingSummaryV3Enabled` (from when the toggle existed, in either
  // direction) is never read — this flag now only listens to the env kill-switch and
  // its default. Set NATIVELY_MEETING_SUMMARY_V3=0 to force the legacy single-pass
  // summary path in an emergency without a release; that is the ONLY remaining way to
  // turn this off. All paths keep a deterministic fallback and honor the
  // post_call_summary data scope.
  meetingSummaryV3: { env: 'NATIVELY_MEETING_SUMMARY_V3', setting: 'meetingSummaryV3Enabled', settingIgnored: true, default: true },
  meetingModeAutoDetect: { env: 'NATIVELY_MEETING_MODE_AUTODETECT', setting: 'meetingModeAutoDetectEnabled', default: true },
  // The LLM-written follow-up draft is now the UNCONDITIONAL default (product decision
  // 2026-08-25) — the experimental settings toggle has been removed. `settingIgnored: true`
  // means a stale persisted `followUpDraftV2Enabled` (from when the toggle existed, in
  // either direction) is never read — this flag now only listens to the env kill-switch and
  // its default. Set NATIVELY_FOLLOWUP_DRAFT_V2=0 to force the deterministic fallback draft
  // in an emergency without a release; that is the ONLY remaining way to turn this off.
  // Since 2026-09-26 no draft is written with the notes: the user clicks Generate
  // (MeetingPersistence.regenerateFollowUpDraft), and this flag decides whether that
  // click, and a notes Regenerate on a meeting that already has a draft, uses the LLM.
  followUpDraftV2: { env: 'NATIVELY_FOLLOWUP_DRAFT_V2', setting: 'followUpDraftV2Enabled', settingIgnored: true, default: true },
  speakerLabelsV1: { env: 'NATIVELY_SPEAKER_LABELS_V1', setting: 'speakerLabelsV1Enabled', default: true },
  // Constrained LLM polish of the Summary (note-content-only, "no new tokens" gated). ON by
  // default — it can only improve readability and always falls back to the deterministic
  // summary, so it never hallucinates or blocks.
  meetingSummaryLlmPolish: { env: 'NATIVELY_MEETING_SUMMARY_LLM_POLISH', setting: 'meetingSummaryLlmPolishEnabled', default: true },
  // Fewer calls and tokens for the same notes (2026-12-13, GitHub discussion #840). Each
  // is an env kill-switch only (no settings toggle), so one can be turned off without a
  // release if a provider's model handles it badly. Off, the prompt and the calls of that
  // part are what they were. Not behind a flag, because they change no prompt: no repair
  // call for an empty reply, and a reply whose brackets or commas are off is put right in
  // code (generateStructured.repairJsonStructure) instead of going to a repair call.
  //   Lean extraction: the chunk reply cites evidence as {"t","q"} with the speaker read
  //     from the transcript line, leaves out fields nothing reads or the code fills in,
  //     and is minified. About a quarter fewer output tokens for the same findings.
  //   Merged polish: one call writes the overview, the Summary and the title, where two
  //     calls each sent the notes. Same checks on each part.
  //   Large chunks (OFF): when the user's own capable model will write the notes, a chunk
  //     is LLMHelper.notesChunkTargetTokens() instead of 3,000 tokens: about half the
  //     calls on a long meeting, and a correction made later in the meeting is more often
  //     in the same chunk as what it corrects. Off because the notes come out shorter
  //     (fewer minor details kept, measured 2026-12-13). Natively-led notes always keep
  //     the standard chunk.
  meetingNotesLeanExtraction: { env: 'NATIVELY_NOTES_LEAN_EXTRACTION', setting: 'meetingNotesLeanExtractionEnabled', settingIgnored: true, default: true },
  meetingNotesMergedPolish: { env: 'NATIVELY_NOTES_MERGED_POLISH', setting: 'meetingNotesMergedPolishEnabled', settingIgnored: true, default: true },
  meetingNotesLargeChunks: { env: 'NATIVELY_NOTES_LARGE_CHUNKS', setting: 'meetingNotesLargeChunksEnabled', settingIgnored: true, default: false },
  // Provider diarization (Deepgram) — opt-in; touches the realtime STT path so default OFF.
  speakerDiarizationV1: { env: 'NATIVELY_SPEAKER_DIARIZATION_V1', setting: 'speakerDiarizationV1Enabled', default: false },
  globalSearchV2: { env: 'NATIVELY_GLOBAL_SEARCH_V2', setting: 'globalSearchV2Enabled', default: false },
  inMeetingSearchV2: { env: 'NATIVELY_IN_MEETING_SEARCH_V2', setting: 'inMeetingSearchV2Enabled', default: false },
  conversationMemoryV2: { env: 'NATIVELY_CONVERSATION_MEMORY_V2', setting: 'conversationMemoryV2Enabled', default: false },
  // DEFAULT ON, via a plain literal — never isInternalDevTestContext. This flag
  // guards a REGRESSION fix (chat history was one turn / 280 chars from V3's
  // default-ON flip on 2026-07-30 until 2026-08-29), and the suites assert the
  // FIXED behaviour. A dev/test-only default would pin a behaviour users never
  // get, which is precisely the failure contracts/flag.ts's header records.
  // Off is a genuine rollback to the one-turn window, not a half state.
  chatHistoryMultiTurn: { env: 'NATIVELY_CHAT_HISTORY_MULTI_TURN', setting: 'chatHistoryMultiTurnEnabled', default: true },
  lectureIntelligenceV2: { env: 'NATIVELY_LECTURE_INTELLIGENCE_V2', setting: 'lectureIntelligenceV2Enabled', default: false },
  diagramIntelligence: { env: 'NATIVELY_DIAGRAM_INTELLIGENCE', setting: 'diagramIntelligenceEnabled', default: false },
  // DEFAULT ON, a plain literal (never isInternalDevTestContext — dev/test must
  // exercise what ships). Kill switch: NATIVELY_SYSTEM_DESIGN_DIAGRAMS=0 or
  // Settings > Intelligence > "Diagrams and charts".
  systemDesignDiagrams: { env: 'NATIVELY_SYSTEM_DESIGN_DIAGRAMS', setting: 'systemDesignDiagramsEnabled', default: true },
  hindsightMemory: { env: 'NATIVELY_HINDSIGHT_MEMORY', setting: 'hindsightMemoryEnabled', default: false },
  hindsightLiveRecall: { env: 'NATIVELY_HINDSIGHT_LIVE_RECALL', setting: 'hindsightLiveRecallEnabled', default: false },
  hindsightPostMeetingRetain: { env: 'NATIVELY_HINDSIGHT_POST_MEETING_RETAIN', setting: 'hindsightPostMeetingRetainEnabled', default: false },
  // Phase 0 — observe-only confidence telemetry. Promoted to unconditional
  // `true` (2026-08-30, user-directed override): the operator explicitly
  // chose to ship the dev/test-validated default to production WITHOUT the
  // packaged-build field validation this flag's prior comment called for.
  // See the 2026-08-30 dev/prod-parity-audit conversation for the tradeoff.
  ragConfidenceGate: { env: 'NATIVELY_RAG_CONFIDENCE_GATE', setting: 'ragConfidenceGateEnabled', default: true },
  // Phase 1 — local cross-encoder rerank escalation (manual/follow-up).
  // Promoted to unconditional `true` (2026-08-30, user-directed override) —
  // same override as ragConfidenceGate above, no packaged-build validation.
  ragLocalRerank: { env: 'NATIVELY_RAG_LOCAL_RERANK', setting: 'ragLocalRerankEnabled', default: true },
  // Phase 2 — Reciprocal Rank Fusion across heterogeneous retrieval sources. Default OFF.
  ragRrfFusion: { env: 'NATIVELY_RAG_RRF_FUSION', setting: 'ragRrfFusionEnabled', default: false },
  // Phase 3 — allow rerank on the live transcript path (prewarmed + budget-
  // guarded). Promoted to unconditional `true` (2026-08-30, user-directed
  // override): the original comment called for soak-testing the local ONNX
  // pressure profile on packaged builds first — that soak test was NOT run.
  // This is the highest-risk promotion in this batch: it runs the reranker
  // on the LIVE transcript path across real user hardware diversity with no
  // field data on memory/CPU pressure. Revert this one first if packaged
  // users report crashes, hangs, or ONNX-related instability.
  ragSpeculativeRerank: { env: 'NATIVELY_RAG_SPECULATIVE_RERANK', setting: 'ragSpeculativeRerankEnabled', default: true },
  // Extension rerankers (see electron/services/reranking/RerankerRegistry.ts).
  // OFF by default and gated a second time by an extension actually being
  // installed AND enabled, so flipping this alone changes nothing.
  extensionRerankers: { env: 'NATIVELY_EXTENSION_RERANKERS', setting: 'extensionRerankersEnabled', default: false },
  // OKF Hybrid Knowledge System. Promoted to unconditional `true` (2026-08-30,
  // user-directed override) — no packaged-build validation.
  okfKnowledgePacks: { env: 'NATIVELY_OKF_KNOWLEDGE_PACKS', setting: 'okfKnowledgePacksEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, user-directed override):
  // this only writes a markdown bundle on an explicit user export action —
  // it never feeds back into retrieval or answer generation, so the risk
  // profile is low relative to the other 2026-08-30 promotions.
  okfMarkdownExport: { env: 'NATIVELY_OKF_MARKDOWN_EXPORT', setting: 'okfMarkdownExportEnabled', default: true },
  okfHybridRetrieval: { env: 'NATIVELY_OKF_HYBRID_RETRIEVAL', setting: 'okfHybridRetrievalEnabled', default: true },
  // Entity/relation graph layer derived from OKF cards (Phase 4). Default OFF.
  okfGraphExpansion: { env: 'NATIVELY_OKF_GRAPH_EXPANSION', setting: 'okfGraphExpansionEnabled', default: false },
  okfKnowledgeUi: { env: 'NATIVELY_OKF_KNOWLEDGE_UI', setting: 'okfKnowledgeUiEnabled', default: false },
  okfUserEditableCards: { env: 'NATIVELY_OKF_USER_EDITABLE_CARDS', setting: 'okfUserEditableCardsEnabled', default: false },
  // OKF Profile Intelligence. Promoted to unconditional `true` (2026-08-30,
  // user-directed override): per contracts/flag.ts's header, this OKF
  // provenance/pack-generation path has never executed inside a shipped
  // build before this change — there is no packaged-build evidence it works
  // end-to-end. This is the flag most directly tied to PI/interview-mode
  // answer quality; verify a real profile pack actually generates on a
  // packaged build before trusting it in front of a live interview. Graph/UI
  // stay OFF everywhere until their phases ship.
  okfProfilePacks: { env: 'NATIVELY_OKF_PROFILE_PACKS', setting: 'okfProfilePacksEnabled', default: true },
  okfProfileHybridRetrieval: { env: 'NATIVELY_OKF_PROFILE_HYBRID_RETRIEVAL', setting: 'okfProfileHybridRetrievalEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, user-directed override) —
  // same low-risk reasoning as okfMarkdownExport above (explicit user export
  // action only, no feedback into retrieval/generation).
  okfProfileMarkdownExport: { env: 'NATIVELY_OKF_PROFILE_MARKDOWN_EXPORT', setting: 'okfProfileMarkdownExportEnabled', default: true },
  okfProfileGraphExpansion: { env: 'NATIVELY_OKF_PROFILE_GRAPH_EXPANSION', setting: 'okfProfileGraphExpansionEnabled', default: false },
  okfProfileKnowledgeUi: { env: 'NATIVELY_OKF_PROFILE_KNOWLEDGE_UI', setting: 'okfProfileKnowledgeUiEnabled', default: false },
  // Safety isolation gates — ON everywhere by default.
  docGroundedStrictIsolation: { env: 'NATIVELY_DOC_GROUNDED_STRICT_ISOLATION', setting: 'docGroundedStrictIsolationEnabled', default: true },
  // Custom-Mode Source Isolation (2026-07-06, hardening/v2.7.0). Default OFF.
  customModeSourceEnforcement: { env: 'NATIVELY_CUSTOM_MODE_SOURCE_ENFORCEMENT', setting: 'customModeSourceEnforcementEnabled', default: false },
  // NOTE (2026-07-02): the false-refusal REPAIR path is INERT unless
  // `okfHybridRetrieval` is also on — the repair gate keys off the active OKF
  // pack's entity/card-title overlap, which only exists when OKF packs are
  // built. With OKF off, a doc-grounded "not mentioned" is always treated as an
  // honest refusal (the safe fallback) regardless of this flag. Toggling this
  // flag alone (without okfHybridRetrieval) has no effect.
  docGroundedFalseRefusalRepair: { env: 'NATIVELY_DOC_GROUNDED_FALSE_REFUSAL_REPAIR', setting: 'docGroundedFalseRefusalRepairEnabled', default: true },
  // Full-JIT final-answer law (2026-07-07). Was default OFF everywhere for
  // stability (2026-07-09); the underlying issue is resolved (2026-07-14
  // flag-parity repair) — restored to `true` everywhere, matching the original
  // intended policy (full-JIT is the intended production behavior, not a
  // dev/test-only experiment). Flip OFF by env/settings if a regression is
  // found in the field.
  //
  // NOTE — asymmetric with the other 4 restored flags: this is the ONLY one
  // of the five NOT scoped to isInternalDevTestContext() — it affects
  // PRODUCTION traffic too (demotes the AOT-precomputed intro/identity string
  // to an evidence block and routes through a real generation call instead of
  // returning it verbatim — a real latency/behavior change, not a no-op
  // restoration). A future reader should not assume this flag is as
  // conservatively scoped as ragConfidenceGate/ragLocalRerank/
  // okfKnowledgePacks/okfHybridRetrieval, which stay production-OFF.
  jitFinalAnswerEnforced: { env: 'NATIVELY_JIT_FINAL_ANSWER_ENFORCED', setting: 'jitFinalAnswerEnforcedEnabled', default: true },
  // ── Context OS / Source Authority Kernel (2026-07-10) ────────────────────
  // Rollout ladder (docs/context-os/): observe → shadow-block → enforce, per
  // surface. Originally everything defaulted OFF in production pending
  // telemetry validation; the umbrella + observe-only surfaces defaulted ON
  // in dev/test so the contamination suite exercised the real path (same
  // convention as okfProfilePacks).
  //
  // PROMOTED TO PRODUCTION DEFAULT-ON (2026-07-18, grounding campaign): this
  // is the "telemetry validation" the original decision was waiting on. This
  // campaign's live-Electron traces (real MiniMax-M3, real thesis document,
  // no mocking) exercised this exact pipeline end-to-end and found it
  // correct: H4 routing dead zone refuted (all 10 phrasings route
  // correctly), NEW-3 false-refusal fabrication found+fixed, THESIS-091
  // query-dependent recall gap found+fixed, C8 rapid-fire desync tested
  // clean (3/3 runs, zero cross-contamination). The stricter invariant this
  // flag enables (one typed EvidencePack before the provider, no
  // unrestricted raw-retrieval fallback, final-prompt validation) is a
  // hallucination-prevention improvement over the legacy path, promoted ON
  // per explicit user instruction after this evidence was presented.
  // contextOsEnforceSourceCapabilities / contextOsPropertyValidation are
  // SEPARATE, stricter enforcement flags not covered by this promotion — see
  // their own comment below; they remain dev/test-only pending their own
  // dedicated rollout decision.
  contextOsEnabled: { env: 'NATIVELY_CONTEXT_OS', setting: 'contextOsEnabled', default: true },
  contextOsManualChatEnabled: { env: 'NATIVELY_CONTEXT_OS_MANUAL_CHAT', setting: 'contextOsManualChatEnabled', default: true },
  contextOsWtaEnabled: { env: 'NATIVELY_CONTEXT_OS_WTA', setting: 'contextOsWtaEnabled', default: true },
  contextOsRecapFollowupEnabled: { env: 'NATIVELY_CONTEXT_OS_RECAP_FOLLOWUP', setting: 'contextOsRecapFollowupEnabled', default: true },
  contextOsEvidencePackEnabled: { env: 'NATIVELY_CONTEXT_OS_EVIDENCE_PACK', setting: 'contextOsEvidencePackEnabled', default: true },
  contextOsMemorySafetyEnabled: { env: 'NATIVELY_CONTEXT_OS_MEMORY_SAFETY', setting: 'contextOsMemorySafetyEnabled', default: true },
  // Real-custom-mode-repair (2026-07-11), Phase 7: these two flags gate the
  // ONLY code paths that actually ACT on the kernel's decision (the
  // clarification short-circuit and the hard capability gate). Before this
  // fix both defaulted to `false` in EVERY environment, including internal
  // dev/test — so the P0 incident's manual-test run computed the CORRECT
  // sourceOwner=clarify decision but nothing downstream was required to obey
  // it (docs/context-os/real-custom-mode-repair/04_AUTHORITY_CONFLICT_REPORT.md).
  // contextOsEnforceSourceCapabilities and contextOsPropertyValidation:
  // promoted to unconditional `true` (2026-08-30, user-directed override).
  // WARNING — unlike the shadow-observation promotions above, these are REAL
  // enforcement gates: they can turn a turn that previously got an answer
  // into a refusal (blocked capability / evidence-property mismatch). The
  // Phase 7 incident report's own requirement — "production flags remain
  // safely default-OFF unless deliberately rolled out" — is being overridden
  // here without the telemetry validation it called for. There is no
  // real-traffic measurement of the false-refusal rate this introduces. If
  // users report answers that used to work now getting refused/declined,
  // these two flags are the first thing to revert.
  contextOsEnforceSourceCapabilities: { env: 'NATIVELY_CONTEXT_OS_ENFORCE_CAPABILITIES', setting: 'contextOsEnforceSourceCapabilitiesEnabled', default: true },
  contextOsPropertyValidation: { env: 'NATIVELY_CONTEXT_OS_PROPERTY_VALIDATION', setting: 'contextOsPropertyValidationEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, SEPARATE user-directed
  // override, same batch as the two flags above): coordinates evidence from
  // multiple explicitly-authorized source families into one answer — a real
  // evidence-handling behavior change, no packaged-build/real-traffic
  // validation. Same revert priority as contextOsEnforceSourceCapabilities/
  // contextOsPropertyValidation if answer composition looks wrong in the field.
  contextOsMultiFamilyEvidenceEnabled: { env: 'NATIVELY_CONTEXT_OS_MULTI_FAMILY_EVIDENCE', setting: 'contextOsMultiFamilyEvidenceEnabled', default: true },
  // Default false (not isInternalDevTestContext) even in dev/test — unlike
  // the Context OS flags above, this one's live-fire behavior was PROVEN to
  // regress real answers in run-032 (see the flag's doc comment). Dev/test
  // should observe the same off-by-default state as production until the
  // classifier is recalibrated against real traffic; it must not be
  // silently exercised by every dev-context test run the way the Context OS
  // rollout flags intentionally are.
  answerRelevanceGuardLive: { env: 'NATIVELY_ANSWER_RELEVANCE_GUARD_LIVE', setting: 'answerRelevanceGuardLiveEnabled', default: false },
  // Promoted to unconditional `true` (2026-08-30, user-directed override).
  // NOTE the tradeoff this flag's own comment documents: awaiting the AOT
  // pipeline before ingestDocument() returns for a JD makes JD upload
  // genuinely, user-facingly SLOWER (real LLM calls in the critical path) —
  // this is not a free correctness fix, it's a deliberate latency-for-
  // correctness tradeoff now shipped to every user.
  atomicJdProfilePackGeneration: { env: 'NATIVELY_ATOMIC_JD_PROFILE_PACK', setting: 'atomicJdProfilePackGenerationEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, dev/prod parity audit): this
  // is a pure shadow-observation side channel (divergence logging only, zero
  // change to processQuestion's return value — see the union member's
  // comment above), so there is no answer-quality or stability risk to
  // running it in production. Never scope a flag like this to
  // isInternalDevTestContext purely to save telemetry volume — that's the
  // exact dev/prod-divergence footgun contracts/flag.ts's header documents.
  pronounRegexShadowObservation: { env: 'NATIVELY_PRONOUN_REGEX_SHADOW_OBSERVATION', setting: 'pronounRegexShadowObservationEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, dev/prod parity audit): Stage
  // 0 is shadow-only (divergence logging, zero change to the prompt/pack/return
  // value — see the union member's comment above). Note this is NOT the same
  // flag as contextOsImpossibleStateGateEnforceForbidden (Stage 1, a REAL
  // behavior change) — see its own entry below for its current default.
  //
  // (This line used to read "that one stays dev/test-only pending its own
  // rollout". It was promoted to `default: true` on 2026-08-30 by user-directed
  // override without the shadow period it names, twelve lines below, so the two
  // comments contradicted each other about one production enforcement gate.
  // The entry below is the accurate one; this cross-reference no longer asserts
  // a default it does not own.)
  contextOsImpossibleStateGateShadow: { env: 'NATIVELY_CONTEXT_OS_IMPOSSIBLE_STATE_GATE_SHADOW', setting: 'contextOsImpossibleStateGateShadowEnabled', default: true },
  // Promoted to unconditional `true` (2026-08-30, user-directed override).
  // WARNING: unlike its Stage 0 shadow sibling above, this IS the real
  // enforcement gate — its own union-member comment calls it "the first REAL
  // behavior change" (it can narrow what evidence the legacy fast path
  // injects, i.e. cause a refusal it previously wouldn't have). It is
  // leak-safe by construction (ANDed in, can only narrow, fails open) but
  // was explicitly deferred pending its own dedicated shadow-observation
  // period (Stage 0 above) precisely because a false-positive here turns a
  // fixable heuristic bug into a permanent structural refusal. No shadow
  // period was actually run before this promotion.
  contextOsImpossibleStateGateEnforceForbidden: { env: 'NATIVELY_CONTEXT_OS_IMPOSSIBLE_STATE_GATE_ENFORCE_FORBIDDEN', setting: 'contextOsImpossibleStateGateEnforceForbiddenEnabled', default: true },
  // Prompt System v2 — PROMOTED TO DEFAULT ON (2026-08-02) after the full
  // benchmark campaign: 8 runs × 600 scenarios vs the frozen legacy prompts
  // (benchmarks/prompt-v2-vs-legacy/results/COMPLETE-WIN.md). Final warm-cache
  // run: 31/32 categories won — every mode, every judge dimension, hard
  // violations 299 vs 341, confidential leaks 1 vs 8, correct silence 12/32 vs
  // 2/32, every format rule, every latency statistic, −61% input tokens. The
  // sole residual (trailing_offer, 2 responses in 600) is noise-floor.
  // Unconditional `true` (not isInternalDevTestContext) for flag parity with
  // production — the 2026-07-14 flag-parity incident is why dev/test must
  // exercise what ships. Kill-switch: NATIVELY_PROMPT_SYSTEM_V2=0 or the
  // promptSystemV2Enabled setting reverts to the legacy constants everywhere
  // (every call site is `resolveSystemPrompt(...) ?? legacy`).
  promptSystemV2: { env: 'NATIVELY_PROMPT_SYSTEM_V2', setting: 'promptSystemV2Enabled', default: true },
  // Literal `true`, NOT isInternalDevTestContext — see the union member's note.
  wtaGovernanceYieldsToV3: { env: 'NATIVELY_WTA_GOVERNANCE_YIELDS_TO_V3', setting: 'wtaGovernanceYieldsToV3Enabled', default: true },
  docGroundedValidatorUsesSentEvidence: { env: 'NATIVELY_DOC_GROUNDED_VALIDATOR_SENT_EVIDENCE', setting: 'docGroundedValidatorUsesSentEvidenceEnabled', default: true },
  // ── Provider Performance Profile ─────────────────────────────────────────
  providerPerformanceProfile: { env: 'NATIVELY_PROVIDER_PERFORMANCE_PROFILE', setting: 'providerPerformanceProfileEnabled', default: true },
  adaptiveStreamIdle: { env: 'NATIVELY_ADAPTIVE_STREAM_IDLE', setting: 'adaptiveStreamIdleEnabled', default: true },
  adaptiveTtft: { env: 'NATIVELY_ADAPTIVE_TTFT', setting: 'adaptiveTtftEnabled', default: true },
  providerPerformanceDiagnostics: { env: 'NATIVELY_PROVIDER_PERFORMANCE_DIAGNOSTICS', setting: 'providerPerformanceDiagnosticsEnabled', default: true },
  calibration: { env: 'NATIVELY_PROVIDER_CALIBRATION', setting: 'providerCalibrationEnabled', default: false },
  capabilityProbe: { env: 'NATIVELY_CAPABILITY_PROBE', setting: 'capabilityProbeEnabled', default: false },
  adaptiveConnectTimeout: { env: 'NATIVELY_ADAPTIVE_CONNECT_TIMEOUT', setting: 'adaptiveConnectTimeoutEnabled', default: true },
  adaptiveImageQuality: { env: 'NATIVELY_ADAPTIVE_IMAGE_QUALITY', setting: 'adaptiveImageQualityEnabled', default: false },
};

const ON_VALUES = new Set(['1', 'true', 'on', 'enabled', 'yes']);
const OFF_VALUES = new Set(['0', 'false', 'off', 'disabled', 'no']);

// Env is read FRESH on every call (no cache). Two reasons: (1) env never changes at
// runtime, so a cache only saves a trivial string-normalize + Set lookup that these
// once-per-answer gates don't need; (2) the electron build bundles this module INLINE
// into every consumer (esbuild bundle:true), so a cached value + a `__reset` hook live
// in each bundle's OWN copy — a reset reachable from one module can't clear another's
// inlined cache, which silently breaks flag flips in tests. Reading fresh makes the
// flag observable identically across every bundle, no shared mutable state required.
function readEnvOverride(key: IntelligenceFlagKey): 'on' | 'off' | null {
  try {
    const raw = (process.env[FLAGS[key].env] || '').trim().toLowerCase();
    if (ON_VALUES.has(raw)) return 'on';
    if (OFF_VALUES.has(raw)) return 'off';
  } catch {
    /* fall through */
  }
  return null;
}

function readSettingOverride(key: IntelligenceFlagKey): boolean | null {
  if (FLAGS[key].settingIgnored) return null;
  try {
    // From electron/intelligence/ → ../services/SettingsManager
    const { SettingsManager } = require('../services/SettingsManager');
    const v = SettingsManager.getInstance().get(FLAGS[key].setting);
    if (v === true) return true;
    if (v === false) return false;
  } catch {
    /* settings unavailable → no override */
  }
  return null;
}

/**
 * Resolve a single intelligence flag. env override wins, then settings opt-in,
 * then the flag's documented default. Never throws.
 */
export function isIntelligenceFlagEnabled(key: IntelligenceFlagKey): boolean {
  const env = readEnvOverride(key);
  if (env === 'on') return true;
  if (env === 'off') return false;
  const setting = readSettingOverride(key);
  if (setting !== null) return setting;
  return resolveFlagDefault(FLAGS[key]);
}

/** The flags that stand differently from their default here, for the setup report (telemetry/setupSnapshot.ts). Never throws. */
export function changedIntelligenceFlags(): { flagsOn: string[]; flagsOff: string[] } {
  const flagsOn: string[] = [];
  const flagsOff: string[] = [];
  for (const key of Object.keys(FLAGS) as IntelligenceFlagKey[]) {
    try {
      const on = isIntelligenceFlagEnabled(key);
      if (on !== resolveFlagDefault(FLAGS[key])) (on ? flagsOn : flagsOff).push(key);
    } catch { /* the others still count */ }
  }
  return { flagsOn, flagsOff };
}

/**
 * True when the flag's value is FORCED by an environment override (NATIVELY_* var set to
 * a recognized on/off value). When true, the env is the authoritative source — callers
 * must NOT persist a contradicting SettingsManager value (e.g. HindsightManager's
 * auto-flip would otherwise write `hindsightMemoryEnabled=true` to settings while
 * `NATIVELY_HINDSIGHT_MEMORY=0` is set, silently re-enabling the flag the moment the
 * user unsets the env). Never throws.
 */
export function isIntelligenceFlagEnvForced(key: IntelligenceFlagKey): boolean {
  return readEnvOverride(key) !== null;
}

/** True when the observe-only IntelligenceTrace should collect (Phase 12/13). */
export const isIntelligenceTraceEnabled = (): boolean => isIntelligenceFlagEnabled('trace');

/**
 * True when the full-JIT final-answer law is enforced: AOT intro/identity/
 * greeting text is demoted to evidence and the provider writes every
 * user-visible final answer. Default ON. Flip OFF to restore the legacy
 * AOT-emit fast paths.
 */
export const isJitFinalAnswerEnforced = (): boolean =>
  isIntelligenceFlagEnabled('jitFinalAnswerEnforced');

/**
 * True when the live long-range follow-up memory should read from the durable
 * transcript store (fullTranscript) rather than the 120s-evicted contextItems.
 * Default OFF — the current behavior is preserved until explicitly opted in.
 */
export const isDurableMemoryWindowEnabled = (): boolean =>
  isIntelligenceFlagEnabled('durableMemoryWindow');

/**
 * True when the observe-only retrieval-confidence telemetry should be computed
 * and emitted (Phase 0 of the smart-retrieval rollout). Default OFF. This flag
 * NEVER changes retrieval output — it only gates the extra `rag_confidence`
 * telemetry + the optional `confidence` field on ModeRetrievedContext, so the
 * low-confidence thresholds for the later local-reranker escalation can be
 * tuned from real traffic before any behavior change ships.
 */
export const isRagConfidenceGateEnabled = (): boolean =>
  isIntelligenceFlagEnabled('ragConfidenceGate');

/**
 * True when the local cross-encoder rerank escalation (Phase 1) may run on a
 * manual/follow-up query whose confidence gate tripped. Default OFF. Requires
 * `ragConfidenceGate` to also be on — the gate provides the low-confidence trip
 * signal that this escalation reacts to. No-ops gracefully if the reranker
 * model can't load.
 */
export const isRagLocalRerankEnabled = (): boolean =>
  isIntelligenceFlagEnabled('ragLocalRerank');

/**
 * True when Reciprocal Rank Fusion across the heterogeneous retrieval sources
 * (modes RAG + Profile Tree + Hindsight) may run (Phase 2). Default OFF. The
 * fusion module is pure + additive; this flag gates whether a (future) consumer
 * consults it — turning it on changes nothing until a caller is wired.
 */
export const isRagRrfFusionEnabled = (): boolean =>
  isIntelligenceFlagEnabled('ragRrfFusion');

/**
 * True when the local rerank escalation may run on the LIVE transcript path
 * (Phase 3), not just manual/follow-up. Safe by construction (prewarmed +
 * inside the existing retrieval budget race). Default OFF. Requires
 * `ragLocalRerank` to also be on — this flag only widens WHERE that reranker
 * is permitted to run.
 */
export const isRagSpeculativeRerankEnabled = (): boolean =>
  isIntelligenceFlagEnabled('ragSpeculativeRerank');

/** True when an enabled reranker EXTENSION may take over the rerank seam from the built-in reranker. */
export const isExtensionRerankersEnabled = (): boolean =>
  isIntelligenceFlagEnabled('extensionRerankers');

/** True when uploaded reference files should be indexed into OKF Knowledge Packs. */
export const isOkfKnowledgePacksEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfKnowledgePacks');

/** True when a generated Knowledge Pack may be exported as an OKF v0.1 Markdown bundle. */
export const isOkfMarkdownExportEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfMarkdownExport');

/** True when OKF cards should be consulted (alongside raw chunks) in document-grounded retrieval. */
export const isOkfHybridRetrievalEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfHybridRetrieval');

/** True when the entity/relation graph layer derived from OKF cards may expand retrieval (Phase 4). */
export const isOkfGraphExpansionEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfGraphExpansion');

/** True when the Knowledge Pack inspector UI is shown (Phase 5). */
export const isOkfKnowledgeUiEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfKnowledgeUi');

/** True when users may edit/approve/reject generated Knowledge Cards (Phase 6). */
export const isOkfUserEditableCardsEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfUserEditableCards');

/** True when a profile OKF Knowledge Pack should be generated on resume/JD ingest. */
export const isOkfProfilePacksEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfProfilePacks');

/** True when profile OKF cards may contribute to answer evidence (still fail-closed on route/policy). */
export const isOkfProfileHybridRetrievalEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfProfileHybridRetrieval');

/** True when a profile Knowledge Pack may be exported as an OKF v0.1 Markdown bundle. */
export const isOkfProfileMarkdownExportEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfProfileMarkdownExport');

/** True when the profile entity/relation graph layer may expand retrieval (Phase 4). */
export const isOkfProfileGraphExpansionEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfProfileGraphExpansion');

/** True when the profile Knowledge Pack inspector UI is shown (Phase 5). */
export const isOkfProfileKnowledgeUiEnabled = (): boolean =>
  isIntelligenceFlagEnabled('okfProfileKnowledgeUi');

/**
 * True when document-grounded custom modes must positively isolate retrieval
 * evidence from Hindsight/profile/persona/general-knowledge context. Default
 * ON everywhere — this is a safety gate, not an experimental feature.
 */
export const isDocGroundedStrictIsolationEnabled = (): boolean =>
  isIntelligenceFlagEnabled('docGroundedStrictIsolation');

/**
 * True when a single bounded regeneration attempt is allowed for a detected
 * false refusal ("I could not find that...") when strong evidence exists in
 * the retrieved context. Default ON everywhere.
 */
export const isDocGroundedFalseRefusalRepairEnabled = (): boolean =>
  isIntelligenceFlagEnabled('docGroundedFalseRefusalRepair');

export function getSourceOwnerEnforcementStage(): SourceOwnerEnforcementStage {
  try {
    const raw = (process.env.NATIVELY_SOURCE_OWNER_ENFORCEMENT_STAGE || '').trim().toLowerCase();
    if (raw === 'off' || raw === 'observe' || raw === 'soft_block' || raw === 'enforce') return raw;
    if (isIntelligenceFlagEnabled('customModeSourceEnforcement')) return 'enforce';
  } catch {
    /* fall through */
  }
  return 'observe';
}

export function isSourceOwnerEnforcementBlocking(): boolean {
  const stage = getSourceOwnerEnforcementStage();
  return stage === 'soft_block' || stage === 'enforce';
}

/**
 * A snapshot of every flag's resolved state — handy for the IntelligenceTrace and
 * the rollout/diagnostics surface. Enumerates the FLAGS record so it can never
 * drift out of sync with the key union when a flag is added.
 */
export function intelligenceFlagSnapshot(): Record<IntelligenceFlagKey, boolean> {
  const out = {} as Record<IntelligenceFlagKey, boolean>;
  for (const key of Object.keys(FLAGS) as IntelligenceFlagKey[]) {
    out[key] = isIntelligenceFlagEnabled(key);
  }
  return out;
}

/** All flag keys (for a settings UI / diagnostics). */
export function intelligenceFlagKeys(): IntelligenceFlagKey[] {
  return Object.keys(FLAGS) as IntelligenceFlagKey[];
}

// ── Flag-parity verification (2026-07-14 real-app source-switch repair) ────
//
// Root cause of the reported benchmark-vs-real-app divergence: five flags
// (ragConfidenceGate/ragLocalRerank/okfKnowledgePacks/okfHybridRetrieval/
// jitFinalAnswerEnforced) were hardcoded `default: false` during a 2026-07-09
// stability rollback, while the benchmark harness relied on the pre-rollback
// dev/test-default-ON behavior — so the SAME build + user configuration
// produced DIFFERENT effective Context OS behavior depending on which surface
// asked. `intelligenceFlagSnapshot()` is the one canonical read every surface
// (benchmark harness, Electron main, renderer diagnostics via the
// `intelligence-flags:get` IPC handler, backend diagnostics) must call — never
// re-derive flag state locally. This section adds an explicit startup
// assertion so a FUTURE regression of this kind fails loudly instead of
// silently, for internal verification builds only.

/**
 * The flags a verification build expects to be ON. Kept as a short, explicit
 * list rather than "every isInternalDevTestContext() flag" so this assertion is
 * legible and doesn't silently grow/shrink as unrelated flags are added.
 *
 * UPDATE (2026-08-30): ragConfidenceGate/ragLocalRerank/okfKnowledgePacks/
 * okfHybridRetrieval are now ALSO production-default-ON (user-directed
 * override, no packaged-build field validation — see each flag's FLAGS
 * registry comment above). This list is left as-is; it still asserts what a
 * verification build depends on, it's just no longer the only environment
 * where these resolve true.
 */
export const REQUIRED_CONTEXT_OS_FLAGS_FOR_VERIFICATION: IntelligenceFlagKey[] = [
  'ragConfidenceGate',
  'ragLocalRerank',
  'okfKnowledgePacks',
  'okfHybridRetrieval',
  'jitFinalAnswerEnforced',
  'contextOsEnabled',
  'contextOsManualChatEnabled',
  'contextOsWtaEnabled',
  'contextOsRecapFollowupEnabled',
  'contextOsEvidencePackEnabled',
  'contextOsMemorySafetyEnabled',
];

/**
 * True only when the process has explicitly opted into verification-mode
 * assertions (`NATIVELY_VERIFICATION_MODE=1`). Never true by default — this
 * must never affect a normal user boot, a packaged build, or an ordinary dev
 * session; it is an opt-in internal check for benchmark/CI/soak runs that want
 * to FAIL FAST if the effective Context OS flags don't match what the
 * verification run assumes.
 */
export function isVerificationModeEnabled(): boolean {
  try {
    return (process.env.NATIVELY_VERIFICATION_MODE || '').trim() === '1';
  } catch {
    return false;
  }
}

/**
 * Assert that every flag in `REQUIRED_CONTEXT_OS_FLAGS_FOR_VERIFICATION` is
 * enabled in THIS process's effective snapshot. No-ops (returns immediately)
 * unless verification mode is explicitly enabled. Throws — rather than
 * logging — so a verification/benchmark/CI run fails immediately and loudly
 * instead of silently exercising a different code path than it believes it
 * is testing. Call once at startup (Electron main, after app.whenReady(); a
 * benchmark harness process at its own entry point).
 */
export function assertVerificationFlagsOrThrow(): void {
  if (!isVerificationModeEnabled()) return;
  const snapshot = intelligenceFlagSnapshot();
  const missing = REQUIRED_CONTEXT_OS_FLAGS_FOR_VERIFICATION.filter((flag) => !snapshot[flag]);
  if (missing.length > 0) {
    throw new Error(
      `Context OS verification started with required flags disabled: ${missing.join(', ')}. `
      + 'Set NATIVELY_VERIFICATION_MODE=0 to run without this check, or fix the flag defaults/env.',
    );
  }
}

/** The SettingsManager key + env var name backing a flag (for a settings UI). */
export function intelligenceFlagMeta(key: IntelligenceFlagKey): { setting: string; env: string; default: boolean } {
  const f = FLAGS[key];
  return { setting: f.setting, env: f.env, default: resolveFlagDefault(f) };
}

/**
 * Persist a flag's value via its SettingsManager key (the same key the flag reads).
 * Used by the dev/experimental settings UI (Phase 14). Pass `null` to clear the
 * override (revert to env/default). False when it was not saved. Defensive — never throws.
 *
 * ALSO writes a paired `*Explicit` sibling key (e.g. `hindsightMemoryEnabledExplicit`)
 * so callers can distinguish "default OFF, user hasn't touched it" (auto-flip is OK)
 * from "user explicitly set OFF" (auto-flip would silently reverse user intent). Only
 * `hindsightMemory` reads this sibling today; the others ignore it.
 */
export function setIntelligenceFlag(key: IntelligenceFlagKey, value: boolean | null): boolean {
  try {
    // OWN-property check (not `FLAGS[key]` truthiness): `FLAGS['__proto__']` /
    // `['constructor']` resolve to Object.prototype members (truthy) with an undefined
    // `.setting`, which would write `settings[undefined]`. Reject non-own keys so a
    // future unvalidated caller can't reach SettingsManager.set with a bad key
    // (security review 2026-06-13 — defense in depth; the IPC path already validates).
    if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(FLAGS, key)) return false;
    const spec = FLAGS[key];
    if (!spec || typeof spec.setting !== 'string') return false;
    // The flag no longer reads its setting (permanently-on, no UI toggle) — persisting a
    // value here would silently do nothing and mislead a future caller. Refuse instead.
    if (spec.settingIgnored) return false;
    const { SettingsManager } = require('../services/SettingsManager');
    const sm = SettingsManager.getInstance();
    // set() is false when the settings file cannot be written: nothing changed then.
    if (value === null) {
      // Clearing the override also clears the explicit marker — the value reverts to
      // the registry default, which is itself a non-explicit state.
      return sm.set(spec.setting, undefined) && sm.set(`${spec.setting}Explicit`, undefined);
    }
    // Mark "explicit" only when value DIFFERS from registry default. This is the key
    // invariant: if the value equals the default, the user hasn't expressed intent
    // beyond the registry default and the auto-flip should still be free to flip.
    // Only `hindsightMemory` actually reads this sibling — others ignore it.
    const isExplicit = value !== resolveFlagDefault(spec);
    return sm.set(spec.setting, value) && sm.set(`${spec.setting}Explicit`, isExplicit ? true : undefined);
  } catch {
    return false;
  }
}

/**
 * Test-only no-op. Env is read fresh on every call, so there is no cache to clear —
 * a test can change `process.env.NATIVELY_*` and the next read reflects it
 * immediately. Kept for API stability with callers that defensively reset.
 */
export function __resetIntelligenceFlagsCache(): void {
  /* intentionally empty — no cached state (see readEnvOverride). */
}
