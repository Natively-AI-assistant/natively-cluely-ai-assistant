import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
export const ORIGINAL_MAIN_SHA256 = 'd8ca5a3794d2e3626e2f022f35d39a3277047ada86ec39a837b24e4821790ef3';
export const HELPER_FILE_NAME = 'chat-resume-port.cjs';

/** @param {string} text @param {string} before @param {string} after @param {string} label */
function replaceOnce(text, before, after, label) {
  const at = text.indexOf(before);
  if (at < 0 || text.indexOf(before, at + before.length) !== -1) {
    throw new Error(`Installed resume port: ${label} must match exactly once`);
  }
  return text.slice(0, at) + after + text.slice(at + before.length);
}

/**
 * Patch only the supplied original compiled main; no file I/O or installed writes.
 * @param {string} source
 * @returns {string}
 */
export function transformInstalledMain(source) {
  return patchInstalledMain(source).source;
}

/** @param {string} source */
function patchInstalledMain(source) {
  if (typeof source !== 'string') throw new TypeError('Compiled main must be JavaScript text.');
  if (createHash('sha256').update(source).digest('hex') !== ORIGINAL_MAIN_SHA256) {
    throw new Error('Installed resume port requires the unchanged original 3.3.1 compiled main (SHA256 mismatch).');
  }
  /** @type {Record<string, number>} */
  const patchCounts = {};
  /** @type {(text: string, before: string, after: string, label: string) => string} */
  const patch = (text, before, after, label) => {
    const result = replaceOnce(text, before, after, label);
    patchCounts[label] = 1;
    return result;
  };
  /** @type {(start: string, end: string, apply: (text: string) => string) => void} */
  const span = (start, end, apply) => {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a + start.length);
    if (a < 0 || b < 0 || source.indexOf(start, a + start.length) !== -1) {
      throw new Error(`Installed resume port: ambiguous or missing span ${start}`);
    }
    source = source.slice(0, a) + apply(source.slice(a, b)) + source.slice(b);
  };

  // Lazy dependency wrappers preserve the original bundle's initialization order.
  // This is the sole shared binding used by the separately applied legacy port.
  const binding = `const __chatResume = require("./${HELPER_FILE_NAME}").createTurnReferenceHelpers({
  chunkScreenDescription: (...args) => (init_screen_retrieval_port(), chunkScreenDescription(...args)),
  createLegacyRetrievalPort: (...args) => (init_legacy_retrieval_port(), createLegacyRetrievalPort(...args)),
  allowsEvidence: (...args) => (init_types5(), allowsEvidence(...args)),
  textCanProveProperty: (...args) => (init_requestedProperty(), textCanProveProperty(...args)),
  extractSafeDocumentText: (...args) => (init_SafeDocumentTextExtractor(), extractSafeDocumentText(...args))
});
`;
  // Put the binding before the original main module's startup code.
  source = patch(source, '// electron/main.ts\n', `${binding}\n// electron/main.ts\n`, 'shared-helper-binding');

  span('function authorityRules(d2) {', 'function capabilityLines(p2) {', (s) => {
    s = patch(s, 'function authorityRules(d2) {\n  const lines3 = [];',
      'function authorityRules(d2, evidence) {\n  const lines3 = [];\n  const personalReference = evidence.some((e) => e.sourceId === "turn-resume" && e.sourceType === "REFERENCE_FILE" && e.acceptedFor.some((claim) => claim.startsWith("USER_")));', 'accepted-personal-reference-authority');
    return patch(s, 'Personal claims require RESUME or verified profile evidence, or the user\'s own SPOKEN words',
      'Personal claims require RESUME or verified profile evidence${personalReference ? ", or authorized REFERENCE_FILE evidence stating those personal facts" : ""}, or the user\'s own SPOKEN words', 'personal-reference-authority-wording');
  });
  source = patch(source, 'push2("source_authority", authorityRules(d2) ? `# Source authority\n${authorityRules(d2)}` : "")',
    'push2("source_authority", authorityRules(d2, input2.evidence) ? `# Source authority\n${authorityRules(d2, input2.evidence)}` : "")', 'compose-accepted-evidence-authority');
  source = patch(source, '(policy.attachedMaterialIsPrimary === true || smallCorpus || packFits) && req.hasAttachedDocuments',
    '(policy.attachedMaterialIsPrimary === true || smallCorpus || packFits || req.turnReferenceAttached === true) && req.hasAttachedDocuments', 'v3-reference-source-primary');

  span('async function buildV3Prompt(input2) {', 'var init_engine_bridge =', (s) => {
    s = patch(s, '    const policy = resolveModePolicy(modeId);',
      '    const policy = resolveModePolicy(modeId);\n    const referenceContext = __chatResume.validateTurnReferenceContext(input2.referenceContext);\n    const attachedSourceCount = referenceContext ? (input2.attachedSourceCount ?? 0) + 1 : input2.attachedSourceCount;', 'v3-reference-validation-count');
    s = patch(s, 'hasAttachedDocuments: (input2.attachedSourceCount ?? 0) > 0 || (input2.profileSourceCount ?? 0) > 0,',
      'hasAttachedDocuments: (attachedSourceCount ?? 0) > 0 || (input2.profileSourceCount ?? 0) > 0,\n      turnReferenceAttached: Boolean(referenceContext),', 'v3-reference-document-presence');
    s = patch(s, 'profileOnlyDocuments: (input2.attachedSourceCount ?? 0) === 0 && (input2.profileSourceCount ?? 0) > 0,',
      'profileOnlyDocuments: (attachedSourceCount ?? 0) === 0 && (input2.profileSourceCount ?? 0) > 0,', 'v3-profile-only-preservation');
    s = patch(s, '      attachedSourceCount: input2.attachedSourceCount,\n      attachedCorpusTokens:',
      '      attachedSourceCount,\n      attachedCorpusTokens:', 'v3-request-source-count');
    s = patch(s, '    const result2 = await orchestrate(req, input2.retrieval);',
      '    const referencePort = referenceContext ? __chatResume.createTurnReferencePort(referenceContext, req.scope) : null;\n    const retrieval = referencePort ? (input2.retrieval ? (init_meeting_retrieval_port(), combineRetrievalPorts([referencePort, input2.retrieval])) : referencePort) : input2.retrieval;\n    const result2 = await orchestrate(req, retrieval);', 'v3-reference-retrieval-port');
    s = patch(s, '      attachedSourceCount: input2.attachedSourceCount,\n      profileSourceCount:',
      '      attachedSourceCount,\n      profileSourceCount:', 'v3-composer-source-count');
    s = patch(s, '        userPrompt: composed.user\n', '        userPrompt: referenceContext ? "[omitted: turn reference attachment]" : composed.user\n', 'v3-prompt-log-privacy');
    s = patch(s, '      if (level2 !== "off") {', '      if (level2 !== "off" && !referenceContext) {', 'v3-collector-privacy');
    return patch(s, '    if (process.env.NATIVELY_E2E === "1") {', '    if (process.env.NATIVELY_E2E === "1" && !referenceContext) {', 'v3-e2e-prompt-ring-privacy');
  });

  span('  const _geminiChatStreamHandler = async (event, message, imagePaths, context2, options) => {',
    '  safeHandle("gemini-chat-stream", _geminiChatStreamHandler);', (s) => {
    s = patch(s, '      const myStreamId = ++_chatStreamId;\n', `      const myStreamId = ++_chatStreamId;
      let referenceContext;
      try {
        referenceContext = __chatResume.validateTurnReferenceContext(options?.referenceContext);
      } catch (error) {
        event.sender.send("gemini-stream-error", error.message, { streamId: myStreamId });
        return null;
      }
`, 'typed-reference-validation');
    s = patch(s, '            question: v3Question,\n            // PR #429', '            question: v3Question,\n            referenceContext,\n            // PR #429', 'typed-v3-reference-forwarding');
    s = patch(s, 'resolveIdentityProbe2(message, probeProfileReady)', 'resolveIdentityProbe2(message, probeProfileReady || Boolean(referenceContext))', 'typed-identity-reference-readiness');
    s = patch(s, '      let manualSourceContract = null;',
      '      const turnReferenceOwnsAnswer = Boolean(referenceContext) && __chatResume.turnReferenceShouldGovern(message, answerPlan.profileContextPolicy, Boolean(imagePaths?.length));\n      let manualSourceContract = null;', 'typed-narrow-candidate-ownership');
    s = patch(s, 'const _hasRefFiles = Boolean((manualActiveMode && manualActiveMode.hasReferenceFiles) ?? false);',
      'const _hasRefFiles = Boolean(referenceContext) || Boolean((manualActiveMode && manualActiveMode.hasReferenceFiles) ?? false);', 'typed-reference-availability');
    s = patch(s, '        }) : null;\n        try {\n          const { recordLegacyTurn:', `        }) : null;
        if (turnReferenceOwnsAnswer) {
          _userExplicitSource = "reference_files";
          manualTurnSourceDecision = resolveTurnSourceDecision2({
            sourceContract: { sourceAuthority: "reference_files_only", defaultOwner: "reference_files", allowedExplicitSwitches: [] },
            explicitRequest: "reference_files",
            availability: { hasReferenceFiles: true, hasProfileFacts: false, hasJobDescription: false, hasLiveTranscript: _hasLiveTranscript, hasMeetingRag: false }
          });
        }
        try {
          const { recordLegacyTurn:`, 'typed-candidate-reference-source-decision');
    s = patch(s, 'persistedSourceAuthority: manualActiveMode?.sourceContract?.sourceAuthority ?? null,',
      'persistedSourceAuthority: turnReferenceOwnsAnswer ? "reference_files_only" : manualActiveMode?.sourceContract?.sourceAuthority ?? null,', 'typed-candidate-source-authority');
    s = patch(s, '            plannerVoicePerspective: answerPlan.voicePerspective,\n            hasReferenceFiles: Boolean(manualActiveMode?.hasReferenceFiles),\n            hasProfileFacts: _hasProfileFactsForTurn,',
      '            plannerVoicePerspective: answerPlan.voicePerspective,\n            hasReferenceFiles: Boolean(referenceContext) || Boolean(manualActiveMode?.hasReferenceFiles),\n            hasProfileFacts: _hasProfileFactsForTurn,', 'typed-contract-reference-availability');
    s = patch(s, 'if (!context2 && !autoContextSnapshot && !imagePaths?.length && isBareFollowUp2(message))',
      'if (!context2 && !autoContextSnapshot && !imagePaths?.length && !referenceContext && isBareFollowUp2(message))', 'typed-followup-reference-guard');
    s = patch(s, 'const profileEvidenceEligible = !imagePaths?.length', 'const profileEvidenceEligible = !referenceContext && !imagePaths?.length', 'typed-profile-reference-guard');
    s = patch(s, '&& manualTurnSourceDecision.requiredEvidenceKinds.every((k3) => KNOWN_COORDINATOR_KINDS.has(k3)) && manualTurnSourceDecision.requiredEvidenceKinds.some((k3) => k3 === "profile_resume" || k3 === "projects" || k3 === "profile_jd");',
      '&& manualTurnSourceDecision.requiredEvidenceKinds.every((k3) => KNOWN_COORDINATOR_KINDS.has(k3)) && (turnReferenceOwnsAnswer || manualTurnSourceDecision.requiredEvidenceKinds.some((k3) => k3 === "profile_resume" || k3 === "projects" || k3 === "profile_jd"));', 'typed-reference-coordinator-kinds');
    s = patch(s, '&& coordinatorInScopeKinds && ownershipAllowsProfileEvidence &&', '&& coordinatorInScopeKinds && (ownershipAllowsProfileEvidence || turnReferenceOwnsAnswer) &&', 'typed-reference-coordinator-ownership');
    s = patch(s, '      if (!isCodingChat && !selectedProfileEvidence && !coordinatorGovernedProfileEvidence', `      if (turnReferenceOwnsAnswer && referenceContext && turnContract && isIntelligenceFlagEnabled("contextOsEvidencePackEnabled")) {
        manualContextOsGeneration = {
          contract: turnContract,
          turnQuestion: message,
          evidencePack: __chatResume.buildTurnReferencePack(referenceContext, message, turnContract, manualContextOsGeneration?.evidencePack),
          modeSnapshot: { modeId: manualActiveMode?.id ?? null, modeName: manualActiveMode?.name ?? null, sourceAuthority: "reference_files_only" },
          turnSourceDecision: manualTurnSourceDecision,
          govern: true
        };
        coordinatorGovernedProfileEvidence = true;
      }
      if (!isCodingChat && !selectedProfileEvidence && !coordinatorGovernedProfileEvidence`, 'typed-reference-evidence-pack');
    s = patch(s, '        } else {\n          try {\n            const orchestrator = llmHelper.getKnowledgeOrchestrator?.();\n            const activeResume = stripUnsupportedDerivedResumeFields(',
      '        } else if (!turnReferenceOwnsAnswer) {\n          try {\n            const orchestrator = llmHelper.getKnowledgeOrchestrator?.();\n            const activeResume = stripUnsupportedDerivedResumeFields(', 'typed-reference-skips-saved-profile-validation-repair');
    return patch(s, '          {\n            answerType: answerPlan.answerType,\n            forbiddenContextLayers:',
      '          {\n            referenceContext,\n            answerType: answerPlan.answerType,\n            forbiddenContextLayers:', 'typed-legacy-reference-forwarding');
  });

  // DA already validates and retains request2.referenceContext. Adapt it to the
  // service's existing referenceFiles input, preserving every original gate.
  source = patch(source, '    let meetingTranscript = "";\n    try {\n      meetingTranscript = appState.getIntelligenceManager()?.getFormattedSpeech?.(SPEECH_WINDOW_SECONDS)',
    '    if (request2.referenceContext?.trim()) {\n      referenceFiles.unshift({ fileName: "Current chat resume", content: request2.referenceContext });\n    }\n    let meetingTranscript = "";\n    try {\n      meetingTranscript = appState.getIntelligenceManager()?.getFormattedSpeech?.(SPEECH_WINDOW_SECONDS)', 'direct-assist-reference-forwarding');

  source = patch(source, '  safeHandle("profile:select-file", async () => {', `  safeHandle("chat:select-resume", async () => {
    try {
      const result = await import_electron45.dialog.showOpenDialog({
        title: "Attach resume to current chat",
        properties: ["openFile"],
        filters: [{ name: "Resume (TXT, DOCX, text PDF)", extensions: ["txt", "docx", "pdf"] }]
      });
      if (result.canceled || result.filePaths.length === 0) return { success: false, cancelled: true };
      const attachment = await __chatResume.readChatResumeAttachment(result.filePaths[0]);
      return { success: true, attachment };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : "Could not read the selected resume." };
    }
  });
  safeHandle("profile:select-file", async () => {`, 'chat-native-resume-picker');
  return { source, patchCounts };
}

/** Generate only new pure helper code; original functions are injected at runtime. */
export function buildTurnReferenceHelper() {
  const esbuild = require('esbuild');
  const turnPath = new URL('../electron/context-intelligence/retrieval/turn-reference.ts', import.meta.url);
  const pickerPath = new URL('../electron/services/ChatResumeAttachment.ts', import.meta.url);
  let turn = readFileSync(turnPath, 'utf8');
  const imports = [
    "import type { EvidenceScope, SourceType } from '../contracts/types';",
    "import type { RetrievalPort } from '../orchestration/orchestrator';",
    "import { createLegacyRetrievalPort } from './legacy-retrieval-port';",
    "import { chunkScreenDescription } from './screen-retrieval-port';",
    "import type { EvidencePack } from '../../intelligence/context-os/evidencePack';",
    "import { allowsEvidence, type TurnContextContract } from '../../intelligence/context-os/types';",
    "import { textCanProveProperty } from '../../intelligence/context-os/requestedProperty';",
  ];
  for (const line of imports) turn = replaceOnce(turn, line, '', `pure helper import ${line}`);
  turn = turn.replace(/^export /gm, '');
  let picker = readFileSync(pickerPath, 'utf8');
  picker = replaceOnce(picker, "import * as path from 'path';", '', 'picker path import');
  picker = replaceOnce(picker, "import { extractSafeDocumentText } from './SafeDocumentTextExtractor';", '', 'picker extractor import');
  picker = picker.replace(/^export /gm, '');
  const exports = 'validateTurnReferenceContext, turnReferenceShouldGovern, renderTurnReference, withTurnReferencePrompt, selectTurnReference, buildTurnReferencePack, createTurnReferencePort, readChatResumeAttachment';
  const wrapper = `const path = require('node:path');
function createTurnReferenceHelpers(deps = {}) {
  const { createLegacyRetrievalPort, chunkScreenDescription, allowsEvidence, textCanProveProperty, extractSafeDocumentText } = deps;
  ${turn}
  ${picker}
  return { ${exports} };
}
module.exports = { createTurnReferenceHelpers, ...createTurnReferenceHelpers() };
`;
  return esbuild.transformSync(wrapper, { loader: 'ts', format: 'cjs', target: 'node18', sourcefile: fileURLToPath(turnPath), legalComments: 'none' }).code;
}

/**
 * Return reviewable artifacts in memory; the caller chooses a staging destination.
 * @param {string} source
 */
export function buildInstalledResumeMain(source) {
  const result = patchInstalledMain(source);
  return {
    ...result,
    helperFiles: { [HELPER_FILE_NAME]: buildTurnReferenceHelper() },
    originalSha256: ORIGINAL_MAIN_SHA256,
    patchedSha256: createHash('sha256').update(result.source).digest('hex'),
  };
}
