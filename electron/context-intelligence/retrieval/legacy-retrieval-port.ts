// electron/context-intelligence/retrieval/legacy-retrieval-port.ts
//
// A RetrievalPort backed by the EXISTING mode retriever.
//
// This is what lets a surface adopt the V3 decision layer before the retrieval
// layer is rebuilt. The orchestrator states WHAT is needed (authorized source
// types, scope, active versions); this adapter asks the legacy retriever for
// candidates and then applies the V3 rules the legacy path never had:
//
//   * scope + active-version filtering BEFORE anything is accepted
//     (Phase 2 measured a 54.8% stale-version rate when this is left to ranking)
//   * claim-authority filtering, so a JD chunk cannot support a user-skill claim
//
// Everything is injected. No import of the legacy stack appears here, so the
// module stays testable without Electron, a DB, or an embedding model.

import type { TurnDecision, EvidenceItem, SourceType } from '../contracts/types';
import type { RetrievalPort } from '../orchestration/orchestrator';
import type { RetrievalAttemptTrace } from '../observability/answer-trace';
import { adaptLegacyChunks, type LegacyChunk } from './legacy-adapter';
import { extractIdentifiers, positionalDirection, POSITIONAL_RE } from './query-rewrite';

/** The shape the legacy retriever returns (ModeHybridRetriever.retrieve). */
export interface LegacyRetrieveFn {
  (query: string, opts: {
    topK: number; timeoutMs: number; exhaustive?: boolean; tokenBudget?: number;
    /** The turn's PLANNED source types (2026-09-11). A port that pools several
     *  types can drop unplanned ones BEFORE its top-k, so a planned type is not
     *  crowded out by one the scope gate would reject anyway. Advisory: the
     *  gate below still filters. */
    sourceTypes?: readonly SourceType[];
    /** The USER'S question, even when `query` is a distilled or model-rewritten
     *  retrieval query. A port whose POLICY (intent boosts, inventory admission)
     *  depends on what was asked must read this, never `query` (2026-09-20). */
    intentQuery?: string;
  }): Promise<LegacyChunk[] | LegacyRetrieveResult>;
}

/**
 * A retriever may return its chunks WITH a note that the pass was degraded
 * (2026-09-30): the mode retriever's lexical-only fallbacks used to be
 * discarded at the port seam, so a turn whose query embed hard-failed looked,
 * in the [V3] line, like a clean pass that found little. Plain arrays remain
 * valid for every retriever that has nothing to report.
 */
export interface LegacyRetrieveResult {
  chunks: LegacyChunk[];
  /** Why the pass ran without its semantic arm (e.g. 'hybrid_threw'). */
  degraded?: string;
}

export interface SourceRegistry {
  /** sourceId -> SourceType. Never guessed: a mislabelled JD defeats authority. */
  sourceTypes: Map<string, SourceType>;
  /** sourceId -> ACTIVE versionId. Absent ⇒ the source is not retrievable. */
  activeVersions: Map<string, string>;
  /** sourceId -> the version a chunk actually came from, when the store knows. */
  chunkVersions?: Map<string, string>;
  /** sourceId -> the scope the source belongs to. Absent ⇒ fails closed. */
  sourceScopes?: Map<string, import('../contracts/types').EvidenceScope>;
}

export interface LegacyPortDeps {
  retrieve: LegacyRetrieveFn;
  registry: SourceRegistry;
  now?: () => number;
  /**
   * Admit chunks whose own version is unknown (see AdaptOptions). Required by
   * the wired manual-chat surface, because the legacy mode-reference store has
   * no version concept; deliberately NOT defaulted on, so a harness that omits
   * `chunkVersions` fails closed instead of measuring an inert filter as a pass.
   */
  assumeCurrentWhenVersionUnknown?: boolean;
  /** See AdaptOptions.assumeInScopeWhenUnknown. Required by the legacy store. */
  assumeInScopeWhenUnknown?: boolean;
}

// ── Targeted-lookup detection (all-files stress run, 2026-08-01) ─────────────
//
// The legacy retriever ranks candidates by hybrid similarity, and a document
// whose pages share boilerplate ("This section is part of the current …")
// makes its own chunks indistinguishable to that ranking: which of them make
// the topK cut is luck. Two observed failures follow directly:
//
//   * "What is TECH-PDF-START-481 associated with?" — the chunk containing the
//     identifier was never a candidate; six sibling chunks of the same PDF were.
//   * "What is the last-page canary?" — the last-page chunk (chunk 13 of 14)
//     missed the cut while pages 3–13 filled every accepted slot.
//
// Both are exact lookups the QUESTION declares structurally, so the port can
// recover them without fixture knowledge and without raising topK globally:
// ONE bounded retry with a distilled query, fired only when the admitted
// evidence visibly lacks what was asked for.

// Extracted to retrieval/query-rewrite.ts (2026-08-28) so the post-stream
// doc-grounded validator can reuse the same distillation instead of retrying
// with the query text that just failed. Behaviour here is unchanged.

// ── A mode's own attachment is always in scope for a document plan ──────────
//
// THE DEFECT (2026-09-07, measured in the user's General mode with a résumé PDF
// and a JD PDF attached and nothing else): "What latency did the FastAPI
// backend handle chatbot requests at?" traced as DOCUMENT_FACT, planned
// [REFERENCE_FILE], candidates 1, admitted 1, EVIDENCE 0 — and the user was
// told the records don't mention it. The same fact surfaced one turn later for
// a second-person phrasing, because that turn planned CANDIDATE_FILE.
//
// Two correct rules collided. `sourceTypeForFile` types a résumé-shaped
// attachment RESUME/CANDIDATE_FILE and a JD JOB_DESCRIPTION so claim authority
// can keep a JD from evidencing the user's experience. And DOCUMENT_FACT
// deliberately narrows RETRIEVAL to the document pools so a value lookup does
// not fan out across the Profile Intelligence résumé/JD pools (deep-run 2,
// issue 5). The narrowing is about identity POOLS. This port never reads one:
// every chunk it returns with MODE_REFERENCE_FILE provenance is a file the
// user put in this mode. For a plan that consults the document pools, such a
// chunk is admissible whatever identity type the shape detector stamped on it.
// Claim authority still runs afterwards, so a JD attachment still cannot
// evidence a USER_* claim — only the planned-type gate is relaxed, and only for
// the mode's own files.
const DOCUMENT_POOL_TYPES: readonly SourceType[] = ['REFERENCE_FILE', 'PROJECT_FILE', 'CODING_SAMPLE'];

function isAdmissibleModeAttachment(e: EvidenceItem, allowed: ReadonlySet<SourceType>): boolean {
  if (e.provenance !== 'MODE_REFERENCE_FILE') return false;
  return DOCUMENT_POOL_TYPES.some((t) => allowed.has(t));
}

// ── A file of the mode handed over WHOLE stays in the prompt (2026-10-04) ───
//
// Measured on main with the evidence-rich benchmark: on a heard Recruiting turn
// the needed claims are about the candidate, and the claim-authority filter
// below keeps only items that can evidence one of them. The mode's own hiring
// job description (typed JOB_DESCRIPTION) cannot, so it was dropped from a pack
// that was otherwise handed over whole: on 13 of 27 heard Recruiting turns,
// including the ones where the candidate asks what the role pays, how much
// travel it has, or whether they would carry the pager. The same file is in the
// prompt on typed turns.
//
// Claim authority exists so a JD's "Postgres required" cannot ANSWER "does the
// candidate have Postgres experience?". That is decided by what an item may
// support (`acceptedFor`, evidenceSupportsClaim), which this does not touch.
// What changes is only presence in the prompt, and only for a file the user
// attached to this mode that the mode port hands over entire: the pack is one
// thing, and a turn that reads it reads all of it.
function isWholeModeFile(e: EvidenceItem): boolean {
  return e.provenance === 'MODE_REFERENCE_FILE'
    && (e.metadata as Record<string, unknown> | undefined)?.wholeDocument === true;
}

// ── The same for a profile document handed over WHOLE (2026-10-05) ──────────
//
// Measured on the evidence-rich benchmark (630 development turns) once the
// whole profile is planned on every retrieving turn: the profile port returned
// the résumé and the job description entire, and this gate removed one or both
// on nine turns. Typed "do I clear their experience bar? count it from my CV"
// lost the job description, so the bar it asks about was not in the prompt;
// with only a job description loaded a question about the user read nothing at
// all (7 items → 0); "why am I leaving <company>" lost both documents.
//
// Presence only, as above: `acceptedFor` and evidenceSupportsClaim still keep
// a job description from supporting a claim about the user. A profile read in
// passages (too large, or raw text missing) keeps the gate exactly as it was.
// The user's own answers are one more whole item of the profile (2026-10-14):
// the same rule keeps them in view on a turn whose claims they cannot evidence.
function isWholeProfileDocument(e: EvidenceItem): boolean {
  return (e.provenance === 'PROFILE_RESUME' || e.provenance === 'PROFILE_JOB_DESCRIPTION' || e.provenance === 'PROFILE_FACT')
    && (e.metadata as Record<string, unknown> | undefined)?.wholeDocument === true;
}

export function createLegacyRetrievalPort(deps: LegacyPortDeps): RetrievalPort {
  const now = deps.now ?? (() => 0);

  return {
    async retrieve({ decision }: { decision: Readonly<TurnDecision> }) {
      const attempts: RetrievalAttemptTrace[] = [];
      if (!decision.retrievalPlan.shouldRetrieve) {
        return { evidence: [], attempts };
      }

      // Only source types the MODE authorized for this turn.
      const allowed = new Set<SourceType>(decision.retrievalPlan.sourceTypes);

      // Claim authority: an item is kept only if it can evidence a claim this
      // turn actually needs. This is what stops "Postgres required" (JD) from
      // answering "does the candidate have Postgres experience?".
      const neededClaims = new Set(
        decision.claimRequirements
          .filter((c) => c.authority === 'PRIVATE_SOURCE_REQUIRED')
          .map((c) => c.claimType),
      );

      /** One retrieve → adapt → authorize pass. Both the primary query and the
       *  targeted retry go through EXACTLY this pipeline: the retry must never
       *  become a side door around scope, version, type or claim filtering. */
      const runPass = async (query: string, attempt: 1 | 2, strategy: string) => {
        const t0 = now();
        let raw: LegacyChunk[] = [];
        let failed: string | undefined;
        let degraded: string | undefined;
        try {
          const got = await deps.retrieve(query, {
            topK: decision.retrievalPlan.maximumCandidates,
            timeoutMs: decision.retrievalPlan.timeoutMs,
            sourceTypes: decision.retrievalPlan.sourceTypes,
            intentQuery: decision.resolvedQuestion,
            ...(decision.retrievalPlan.exhaustive ? { exhaustive: true } : {}),
            ...(typeof decision.retrievalPlan.evidenceTokens === 'number' ? { tokenBudget: decision.retrievalPlan.evidenceTokens } : {}),
            ...(decision.retrievalPlan.wholeProfile === true ? { wholeProfile: true } : {}),
            ...(decision.retrievalPlan.wholeOwnAnswers === true ? { wholeOwnAnswers: true } : {}),
          });
          if (Array.isArray(got)) raw = got;
          else {
            raw = Array.isArray(got?.chunks) ? got.chunks : [];
            if (typeof got?.degraded === 'string' && got.degraded) degraded = got.degraded;
          }
        } catch (e) {
          // §22.1: a retrieval failure is RECORDED, never silently converted
          // into an ungrounded answer that looks grounded.
          failed = e instanceof Error ? e.message : String(e);
        }

        const adapted = adaptLegacyChunks(raw, {
          scope: decision.scope,
          sourceTypes: deps.registry.sourceTypes,
          activeVersions: deps.registry.activeVersions,
          chunkVersions: deps.registry.chunkVersions,
          sourceScopes: deps.registry.sourceScopes,
          assumeCurrentWhenVersionUnknown: deps.assumeCurrentWhenVersionUnknown,
          assumeInScopeWhenUnknown: deps.assumeInScopeWhenUnknown,
        });

        const inScope = adapted.evidence.filter((e) => allowed.has(e.sourceType) || isAdmissibleModeAttachment(e, allowed));
        const kept: EvidenceItem[] = neededClaims.size
          ? inScope.filter((e) => e.acceptedFor.some((c) => neededClaims.has(c)) || isWholeModeFile(e) || isWholeProfileDocument(e))
          : inScope;

        // Post-adapter drops, made observable (context-debug, 2026-08-01):
        // "20 admitted, 0 evidence" was a reachable and unexplainable
        // telemetry state before these were recorded.
        const inScopeSet = new Set(inScope);
        const keptSet = new Set(kept);
        // Title + declared status ride along so the ignored side of a
        // precedence decision can be RECORDED (conversation state), not just
        // counted — "why did you ignore the other values?" needs to know the
        // ignored source was retired, not merely that something was dropped.
        const describe = (e: EvidenceItem) => {
          const s = (e.metadata as Record<string, unknown> | undefined)?.documentStatus;
          return {
            ...(e.documentTitle ? { documentTitle: e.documentTitle } : {}),
            ...(typeof s === 'string' ? { documentStatus: s } : {}),
          };
        };
        const rejections: Array<{ sourceId: string; reason: string; documentTitle?: string; documentStatus?: string }> = [
          ...adapted.rejected.map((r) => ({ sourceId: r.sourceId, reason: r.reason })),
        ];
        for (const e of adapted.evidence) {
          if (!inScopeSet.has(e)) rejections.push({ sourceId: e.sourceId, reason: 'PLANNED_TYPE_FILTER', ...describe(e) });
          else if (!keptSet.has(e)) rejections.push({ sourceId: e.sourceId, reason: 'CLAIM_AUTHORITY', ...describe(e) });
        }

        attempts.push({
          attempt,
          strategy,
          queries: [query],
          candidateCount: raw.length,
          admittedAfterScopeFilter: adapted.evidence.length,
          rejectedByScopeFilter: adapted.rejected.length,
          rejections,
          durationMs: now() - t0,
          ...(failed ? { failed } : {}),
          ...(degraded ? { degraded } : {}),
        });

        return kept;
      };

      const primaryQuery = decision.retrievalPlan.queries[0] ?? decision.resolvedQuestion;
      const primary = await runPass(primaryQuery, 1, 'legacy_mode_hybrid');

      // ── PROPERTY-AWARE RETRY ──────────────────────────────────────────────
      // Bounded and deterministic: at most ONE extra retrieval, only when the
      // question names an exact identifier that no admitted chunk contains, or
      // targets a document position. Never expands to unauthorized sources —
      // the retry runs through the same runPass filters.
      // Read from the question as asked: the routing text has lost some words ("ER-2026-14" is "-2026-14" there, 2026-12-24).
      const asked = decision.askedQuestion ?? decision.resolvedQuestion;
      const identifiers = extractIdentifiers(asked);
      const identifierMissing =
        identifiers.length > 0 &&
        !primary.some((e) => identifiers.some((id) => e.content.toLowerCase().includes(id.toLowerCase())));
      const direction = positionalDirection(asked);

      let merged = primary;
      if (identifierMissing || direction) {
        const retryQuery = identifierMissing
          ? identifiers.join(' ')
          // Strip the positional compound so lexical search finds the asked-for
          // head term wherever it sits ("last-page canary" → "canary").
          : asked.replace(new RegExp(POSITIONAL_RE.source, 'gi'), ' ').replace(/\s+/g, ' ').trim();
        const retry = retryQuery
          ? await runPass(retryQuery, 2, identifierMissing ? 'targeted_exact_lookup' : 'targeted_positional')
          : [];

        // Merge without double-counting: evidenceId is derived from
        // sourceId+chunkIndex, but chunkIndex-less stores fall back to the raw
        // array index, so the key includes a content prefix as a tiebreaker.
        const seen = new Set<string>();
        const key = (e: EvidenceItem) =>
          `${e.sourceId}|${e.chunkIndex ?? '?'}|${e.content.replace(/\s+/g, ' ').slice(0, 80)}`;
        merged = [];
        for (const e of [...primary, ...retry]) {
          const k = key(e);
          if (!seen.has(k)) { seen.add(k); merged.push(e); }
        }
      }

      // STATUS PRECEDENCE (deep-run 2, issue 4): a retired document's chunk
      // must never outrank a current one on similarity alone — retired pricing
      // beat active pricing in the live run. Retired-class sources sort BELOW
      // every current/unknown source unless the question explicitly asks for
      // the historical value.
      const wantsHistorical = /\b(retired|legacy|archived|old|previous|former|superseded|original|historical)\b/i
        .test(decision.resolvedQuestion);
      const RETIRED = new Set(['retired', 'deprecated', 'archived', 'superseded', 'legacy', 'obsolete', 'expired', 'outdated']);
      const statusClass = (e: EvidenceItem): number => {
        if (wantsHistorical) return 0;
        const s = (e.metadata as Record<string, unknown> | undefined)?.documentStatus;
        return typeof s === 'string' && RETIRED.has(s) ? 1 : 0;
      };

      // EXPLICITLY-NAMED document targeting (deep-run 2, issue 8): when the
      // question names a specific attachment ("the DECOY candidate ID",
      // "the formula sheet"), chunks from files whose NAME shares a
      // distinctive question token outrank everything else. Generic filename
      // matching — no fixture vocabulary; inert when no title matches.
      const qTokens = new Set(
        decision.resolvedQuestion.toLowerCase().replace(/[^a-z0-9\s_-]/g, ' ').split(/\s+/)
          .filter((w) => w.length > 3),
      );
      // COUNT of distinctive shared tokens, not a boolean: "the decoy
      // candidate ID" shares one token with the primary résumé's filename
      // ("candidate") but two with the decoy's ("candidate", "decoy") — the
      // more specifically named file wins.
      //
      // A count below 2 is NOT an explicit file reference and scores 0: one
      // incidental token ("pricing" in pricing-archive-2023.pdf) placed this
      // tier above status precedence and re-inverted the retired-below-current
      // ordering one commit after it was fixed (audit 2026-08-01). Two shared
      // distinctive tokens is the threshold at which the question is naming
      // the file rather than sharing its vocabulary.
      const titleMatchCount = (e: EvidenceItem): number => {
        const title = (e.documentTitle ?? '').toLowerCase();
        if (!title) return 0;
        const n = new Set(title.split(/[^a-z0-9]+/).filter((t) => t.length > 3 && qTokens.has(t))).size;
        return n >= 2 ? n : 0;
      };

      // EXACT-IDENTIFIER tier: a chunk containing the very code the question
      // asks about outranks everything — asking about "QF-2026-0514" is as
      // explicit as naming a file, so this sits above status precedence too.
      const identifierHit = (e: EvidenceItem): number =>
        identifiers.length && identifiers.some((id) => e.content.toLowerCase().includes(id.toLowerCase())) ? 1 : 0;

      // POSITIONAL tier: for "last-page …" prefer each multi-chunk document's
      // extremal chunk. Only documents with ≥2 indexed candidate chunks get a
      // target — a single-chunk file is trivially both its first and last page
      // and must not be boosted for free. Sits BELOW status precedence: a
      // retired document's last page must not beat current evidence.
      let positionalHit = (_e: EvidenceItem): number => 0;
      if (direction) {
        const perDoc = new Map<string, number[]>();
        for (const e of merged) {
          if (typeof e.chunkIndex !== 'number') continue;
          const list = perDoc.get(e.sourceId) ?? [];
          list.push(e.chunkIndex);
          perDoc.set(e.sourceId, list);
        }
        const target = new Map<string, number>();
        for (const [sid, idxs] of perDoc) {
          const uniq = [...new Set(idxs)].sort((a, b) => a - b);
          if (uniq.length < 2) continue;
          if (direction === 'first') target.set(sid, uniq[0]);
          else if (direction === 'last') target.set(sid, uniq[uniq.length - 1]);
          else target.set(sid, uniq[Math.floor(uniq.length / 2)]);
        }
        positionalHit = (e: EvidenceItem): number =>
          typeof e.chunkIndex === 'number' && target.get(e.sourceId) === e.chunkIndex ? 1 : 0;
      }

      const sorted = merged.sort((a, b) =>
        identifierHit(b) - identifierHit(a)
        || titleMatchCount(b) - titleMatchCount(a)
        || statusClass(a) - statusClass(b)
        || positionalHit(b) - positionalHit(a)
        || b.finalScore - a.finalScore);

      // ── ACCEPTED-SLICE FILL ───────────────────────────────────────────────
      // Three rules, applied in order of authority:
      //
      //  1. STATUS PARTITION (audit MEDIUM, 2026-08-01): the diversity
      //     round-robin used to walk per-type lists in lockstep, so a retired
      //     chunk of type B re-entered ahead of current chunks of type A —
      //     re-promoting exactly what the sort had demoted. Current-class
      //     items now fill every slot they can before any retired-class item
      //     is considered.
      //  2. PER-TYPE round-robin (deep-run 2, issue 5): a flooded pool (résumé
      //     chunks on a project question) must not consume every slot; each
      //     planned type with admitted evidence keeps at least one.
      //  3. PER-DOCUMENT interleave within a type (all-files stress run): a
      //     large PDF and a small summary are both PROJECT_FILE, and the PDF's
      //     sibling chunks consumed the whole type allotment — the "small file
      //     loses to large distractor" failure. Documents within a type now
      //     alternate, best-first; a type with one document is unchanged.
      //
      // Exact duplicates (same source, same normalized text) are dropped
      // outright — they add zero information. Deliberately NOT fuzzy: the
      // observed flooding chunks share a boilerplate opening but differ in
      // body, and a similarity threshold could discard the only chunk that
      // contains the asked-for fact.
      const max = decision.retrievalPlan.maximumAcceptedEvidence;
      const ranked: EvidenceItem[] = [];
      const seenContent = new Set<string>();
      // An EXPLICIT reference — the exact identifier, or a file the question
      // names with ≥2 distinctive tokens — is exempt from status demotion in
      // the fill, mirroring the sort tiers above: "what price is in the
      // pricing archive?" must lead with the archive even though it is
      // archived, while un-named retired chunks still fill last.
      const fillClass = (e: EvidenceItem): number =>
        identifierHit(e) || titleMatchCount(e) > 0 ? 0 : statusClass(e);
      const classes: EvidenceItem[][] = [[], []];
      for (const e of sorted) {
        const ck = `${e.sourceId}|${e.content.replace(/\s+/g, ' ').trim().toLowerCase()}`;
        if (seenContent.has(ck)) continue;
        seenContent.add(ck);
        classes[fillClass(e)].push(e);
      }

      for (const cls of classes) {
        if (ranked.length >= max) break;

        // type -> document -> chunks, all in best-first insertion order.
        const byType = new Map<string, Map<string, EvidenceItem[]>>();
        for (const e of cls) {
          const docs = byType.get(e.sourceType) ?? new Map<string, EvidenceItem[]>();
          const doc = docs.get(e.sourceId) ?? [];
          doc.push(e);
          docs.set(e.sourceId, doc);
          byType.set(e.sourceType, docs);
        }

        // Interleave documents within each type (rule 3).
        const perType: EvidenceItem[][] = [...byType.values()].map((docs) => {
          const lists = [...docs.values()];
          if (lists.length <= 1) return lists[0] ?? [];
          const out: EvidenceItem[] = [];
          for (let round = 0; out.length < cls.length; round++) {
            let added = false;
            for (const l of lists) {
              const item = l[round];
              if (item) { out.push(item); added = true; }
            }
            if (!added) break;
          }
          return out;
        });

        // Round-robin across types (rule 2), inside this status class only
        // (rule 1).
        if (perType.length <= 1) {
          for (const e of perType[0] ?? []) {
            if (ranked.length >= max) break;
            ranked.push(e);
          }
        } else {
          for (let round = 0; ranked.length < max; round++) {
            let added = false;
            for (const g of perType) {
              if (ranked.length >= max) break;
              const item = g[round];
              if (item) { ranked.push(item); added = true; }
            }
            if (!added) break;
          }
        }
      }

      // SCORE_CAP bookkeeping over the final selection (the per-pass rejection
      // reasons were recorded in runPass).
      const rankedSet = new Set(ranked);
      const last = attempts[attempts.length - 1];
      if (last) {
        for (const e of merged) {
          if (rankedSet.has(e)) continue;
          const s = (e.metadata as Record<string, unknown> | undefined)?.documentStatus;
          last.rejections?.push({
            sourceId: e.sourceId,
            reason: 'SCORE_CAP',
            ...(e.documentTitle ? { documentTitle: e.documentTitle } : {}),
            ...(typeof s === 'string' ? { documentStatus: s } : {}),
          });
        }
      }

      return { evidence: ranked, attempts };
    },
  };
}
