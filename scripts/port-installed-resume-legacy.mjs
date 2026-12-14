// Localized port for the installed 3.3.1 main member (SHA-256
// d8ca5a3794d2e3626e2f022f35d39a3277047ada86ec39a837b24e4821790ef3).
// The coordinator supplies __chatResume. This module does no I/O and never
// evaluates the bundle or modifies the installation. Run it after the main port.

/** @param {string} source @param {string} before @param {string} after @param {string} label */
function replaceUnique(source, before, after, label) {
  const at = source.indexOf(before);
  if (at < 0 || source.indexOf(before, at + 1) !== -1) {
    throw new Error(`Installed legacy port: expected one exact span for ${label}.`);
  }
  return source.slice(0, at) + after + source.slice(at + before.length);
}

/**
 * @param {string} source Original compiled main after the coordinator's main/V3 port.
 * @returns {string} Patched JavaScript; throws on missing or non-unique spans.
 */
export function transformInstalledLegacy(source) {
  if (typeof source !== 'string') throw new TypeError('Installed main source must be a string.');
  /** @param {string} before @param {string} after @param {string} label */
  const patch = (before, after, label) => { source = replaceUnique(source, before, after, label); };

  patch(
    '        const callerSuppliedContextForPriorResolution = context2;\n        let callerPassedV2Prompt = false;',
    `        let callerSuppliedContextForPriorResolution = context2;
        const turnReference = __chatResume.validateTurnReferenceContext(routeOptions?.referenceContext);
        const turnReferenceBlock = turnReference ? __chatResume.renderTurnReference(__chatResume.selectTurnReference(turnReference, message)) : "";
        let callerPassedV2Prompt = false;`,
    'legacy turn reference entry',
  );
  patch(
    '        const shouldRunKnowledge = !ignoreKnowledgeMode && !documentGroundedCustomModeActive && this.knowledgeOrchestrator?.isKnowledgeMode() && this.isProfileIntelligenceAllowedForTurn(routeOptions?.pinnedModeId);',
    '        const shouldRunKnowledge = !ignoreKnowledgeMode && !turnReference && !documentGroundedCustomModeActive && this.knowledgeOrchestrator?.isKnowledgeMode() && this.isProfileIntelligenceAllowedForTurn(routeOptions?.pinnedModeId);',
    'prevent a saved-profile intercept from replacing a turn reference',
  );
  patch(
    '        const contextScopes = [\n          ...extraDataScopes,\n          ...context2?.trim() ? ["transcript"] : [],',
    '        const contextScopes = [\n          ...extraDataScopes,\n          ...turnReference ? ["reference_files"] : [],\n          ...context2?.trim() ? ["transcript"] : [],',
    'declare reference scope before all legacy dispatch',
  );
  patch(
    '          if (deniedOutboundScopes.includes("reference_files") && forceDocumentGrounding && !ollamaAvailable) {',
    '          if (deniedOutboundScopes.includes("reference_files") && (forceDocumentGrounding || turnReference) && !ollamaAvailable) {',
    'block cloud dispatch when the turn reference is withheld',
  );
  patch(
    '            const ollamaScopePrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));\n            yield* this.streamWithOllama(message, context2, ollamaScopePrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));',
    '            const ollamaScopePrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));\n            const localMessage = turnReferenceBlock ? __chatResume.withTurnReferencePrompt(message, turnReferenceBlock) : message;\n            yield* this.streamWithOllama(localMessage, context2, ollamaScopePrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));',
    'early local scope fallback reference framing',
  );
  patch(
    '          if (deniedOutboundScopes.includes("transcript")) context2 = void 0;\n          if (deniedOutboundScopes.includes("reference_files")) context2 = void 0;',
    '          if (deniedOutboundScopes.includes("transcript")) {\n            context2 = void 0;\n            if (turnReference) callerSuppliedContextForPriorResolution = void 0;\n          }\n          if (deniedOutboundScopes.includes("reference_files")) context2 = void 0;',
    'withheld transcript cannot reappear as a governed referent',
  );
  patch(
    '                for await (const piece of this.streamWithCustom(message, context2, imagePaths, endpointPrompt, abortSignal)) {',
    '                const localMessage = turnReferenceBlock ? __chatResume.withTurnReferencePrompt(message, turnReferenceBlock) : message;\n                for await (const piece of this.streamWithCustom(localMessage, context2, imagePaths, endpointPrompt, abortSignal)) {',
    'early custom vision reference framing',
  );
  patch(
    '              const localVisionPrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));\n              yield* this.streamWithOllama(message, context2, localVisionPrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));',
    '              const localVisionPrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));\n              const localMessage = turnReferenceBlock ? __chatResume.withTurnReferencePrompt(message, turnReferenceBlock) : message;\n              yield* this.streamWithOllama(localMessage, context2, localVisionPrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));',
    'early local vision reference framing',
  );
  patch(
    '        let contextOsGoverningBlock = "";\n        let contextOsGovernedPack = null;',
    '        if (turnReferenceBlock) evidenceBlockForPrompt = [turnReferenceBlock, evidenceBlockForPrompt].filter(Boolean).join("\\n\\n");\n        let contextOsGoverningBlock = "";\n        let contextOsGovernedPack = null;',
    'include turn reference in raw document grounding',
  );
  patch(
    `          const callerPreResolvedPack = Boolean(_cog?.evidencePack);
          if (_cog && _cog.govern && !v3OwnedTurn && (forceDocumentGrounding || callerPreResolvedPack) && isIntelligenceFlagEnabled2("contextOsEvidencePackEnabled")) {
            const { renderGoverningFactualBlock: renderGoverningFactualBlock2 } = (init_context_os(), __toCommonJS(context_os_exports));
            const pack = _cog.evidencePack;`,
    `          const callerPreResolvedPack = Boolean(_cog?.evidencePack);
          if (turnReference && _cog?.govern && !v3OwnedTurn && _cog.contract?.sourceOwner === "reference_files" && !forceDocumentGrounding && !callerPreResolvedPack) {
            throw new Error("governed turn missing canonical EvidencePack");
          }
          if (_cog && _cog.govern && !v3OwnedTurn && (forceDocumentGrounding || callerPreResolvedPack) && isIntelligenceFlagEnabled2("contextOsEvidencePackEnabled")) {
            const { renderGoverningFactualBlock: renderGoverningFactualBlock2 } = (init_context_os(), __toCommonJS(context_os_exports));
            if (turnReference && _cog.contract.sourceOwner === "reference_files"
                && _cog.evidencePack?.packId !== (_cog.contract.turnId + ":turn-reference")
                && !_cog.evidencePack?.items.some((item) => item.sourceId === "turn-resume")) {
              _cog.evidencePack = __chatResume.buildTurnReferencePack(turnReference, message, _cog.contract, _cog.evidencePack);
            }
            const pack = _cog.evidencePack;`,
    'merge only into an already authorized reference owner pack',
  );
  patch(
    '          if (governedContext?.govern && forceDocumentGrounding) throw cogErr;',
    '          if (governedContext?.govern && (forceDocumentGrounding || turnReference)) throw cogErr;',
    'fail closed on attachment pack errors',
  );
  patch(
    '        if (contextOsGoverningBlock) {\n          message = userContent;\n          context2 = void 0;\n          combinedContext = "";\n        }\n        let contextOsFinalPromptValidation;',
    `        if (turnReferenceBlock) {
          const alreadyFactual = Boolean(contextOsGoverningBlock) || (forceDocumentGrounding && evidenceBlockForPrompt.includes(turnReferenceBlock));
          userContent = __chatResume.withTurnReferencePrompt(userContent, alreadyFactual ? "" : turnReferenceBlock);
        }
        if (contextOsGoverningBlock || turnReferenceBlock) {
          message = userContent;
          context2 = void 0;
          combinedContext = "";
        }
        let contextOsFinalPromptValidation;`,
    'normalize raw and typed references for every transport',
  );

  // Keep the installed design/speech trim and add documents as atomic segments.
  patch(
    '    const line = lines3[i4];\n    const design = DESIGN_OPEN.test(line);',
    String.raw`    const line = lines3[i4];
    const reference = /^\s*<(reference_file|evidence)\b([^>]*)>/i.exec(line);
    if (reference && (reference[1].toLowerCase() === "reference_file" || /\b(?:source_type\s*=\s*["'](?:REFERENCE_FILE|RESUME|JOB_DESCRIPTION|PROJECT_FILE|CANDIDATE_FILE|CODING_SAMPLE)|source_kind\s*=\s*["'](?:mode_reference_file|mode_reference_chunk|okf_document_card))["']/i.test(reference[2]))) {
      const close = new RegExp("</" + reference[1] + "\\s*>", "i");
      let end = i4;
      while (end < lines3.length - 1 && !close.test(lines3[end])) end += 1;
      flush();
      out.push({ kind: "reference", lines: lines3.slice(i4, end + 1) });
      i4 = end;
      continue;
    }
    const design = DESIGN_OPEN.test(line);`,
    'retain document opener and body as one local trim segment',
  );
  patch(
    '    if (segment.kind !== "design") continue;\n    const removed = segment.lines.reduce((n2, line) => n2 + line.length + 1, 0);',
    `    if (segment.kind !== "reference") continue;
    const note = "(An attached reference did not fit this model and was omitted. Do not infer facts from its missing contents.)";
    const removed = segment.lines.reduce((n2, line) => n2 + line.length + 1, 0);
    length += note.length + 1 - removed;
    segments[i4] = { kind: "plain", lines: [note] };
  }
  for (let i4 = 0; i4 < segments.length && !fits(); i4 += 1) {
    const segment = segments[i4];
    if (segment.kind !== "design") continue;
    const removed = segment.lines.reduce((n2, line) => n2 + line.length + 1, 0);`,
    'omit references whole before sacrificing a design',
  );

  // This symbol is main-process provenance, never renderer input or prompt text.
  // Only the coordinator's newly inserted resume gets marked. Existing mode
  // files (including one with the same display name) retain the original path.
  if (source.includes('const __chatResume =')) {
    patch(
      '      referenceFiles.unshift({ fileName: "Current chat resume", content: request2.referenceContext });',
      '      referenceFiles.unshift({ fileName: "Current chat resume", content: request2.referenceContext, [Symbol.for("natively.currentChatResume")]: true });',
      'mark the newly forwarded Direct Assist resume',
    );
  }
  patch(
    '      totalChars: typeof declared === "number" && declared > content.length ? declared : content.length\n    }));',
    '      totalChars: typeof declared === "number" && declared > content.length ? declared : content.length,\n      ...file2[Symbol.for("natively.currentChatResume")] === true ? { [Symbol.for("natively.currentChatResume")]: true } : {}\n    }));',
    'carry resume provenance through Direct Assist normalization',
  );
  patch(
    '    totalChars: file2.totalChars ?? file2.content.length\n  }));\n  return Object.freeze(bounded);',
    '    totalChars: file2.totalChars ?? file2.content.length,\n    ...file2[Symbol.for("natively.currentChatResume")] === true ? { [Symbol.for("natively.currentChatResume")]: true } : {}\n  }));\n  return Object.freeze(bounded);',
    'carry resume provenance through Direct Assist file size bounding',
  );
  patch(
    `  while (included.length > 1 && fixedCost + included.length * perFileFloor > maxChars) {
    const dropped = included.pop();
    fixedCost -= referenceSectionHeader(dropped.fileName).length + REFERENCE_SECTION_SEPARATOR.length;
  }`,
    `  const turnResumeAttached = usable.some((file2) => file2[Symbol.for("natively.currentChatResume")] === true);
  let minimumBodyCost = turnResumeAttached ? included.reduce((sum, file2) => sum + Math.min(file2.content.length, perFileFloor), 0) : 0;
  while (included.length > 1 && fixedCost + (turnResumeAttached ? minimumBodyCost : included.length * perFileFloor) > maxChars) {
    const dropped = included.pop();
    fixedCost -= referenceSectionHeader(dropped.fileName).length + REFERENCE_SECTION_SEPARATOR.length;
    minimumBodyCost -= Math.min(dropped.content.length, perFileFloor);
  }`,
    'retain complete short files within the Direct Assist allocation floor',
  );
  patch(
    '  const diagram = resolveDirectAssistDiagram(request2, parts.history);\n  const systemPrompt = (() => {\n    if (!diagram.contractSignals) return DIRECT_ASSIST_SYSTEM_PROMPT;',
    '  const diagram = resolveDirectAssistDiagram(request2, parts.history);\n  const referenceSystemPrompt = parts.referenceContext && request2.referenceFiles.some((file2) => file2[Symbol.for("natively.currentChatResume")] === true) ? DIRECT_ASSIST_SYSTEM_PROMPT + "\\nUse a resume as factual background for the current question. Only attribute experience, skills, employers, dates, or achievements to the person when the supplied material states them; say when a requested detail is missing." : DIRECT_ASSIST_SYSTEM_PROMPT;\n  const systemPrompt = (() => {\n    if (!diagram.contractSignals) return referenceSystemPrompt;',
    'Direct Assist personal-fact instruction only when reference material survives',
  );
  patch(
    '      const withContract = diagramModules().appendDiagramContract(DIRECT_ASSIST_SYSTEM_PROMPT, diagram.contractSignals, { surface: "live", tier });',
    '      const withContract = diagramModules().appendDiagramContract(referenceSystemPrompt, diagram.contractSignals, { surface: "live", tier });',
    'carry the reference rule with Direct Assist diagram contracts',
  );
  patch(
    '    return DIRECT_ASSIST_SYSTEM_PROMPT;\n  })();\n  if (diagram.contractSignals && diagram.designBlock && systemPrompt === DIRECT_ASSIST_SYSTEM_PROMPT) {',
    '    return referenceSystemPrompt;\n  })();\n  if (diagram.contractSignals && diagram.designBlock && systemPrompt === referenceSystemPrompt) {',
    'preserve installed diagram contract fitting',
  );

  return source;
}
