// electron/services/modes/ModeHybridRetriever.ts
// Hybrid retrieval for mode reference files combining FTS/BM25 + vector semantic search.
// Falls back to lexical-only if embedding provider is unavailable (graceful degradation).
// Supports incremental index updates via file-hash tracking.

import { ModeReferenceFile } from '../ModesManager';
import { VectorStore, ScoredChunk } from '../../rag/VectorStore';
import { EmbeddingPipeline } from '../../rag/EmbeddingPipeline';
import Database from 'better-sqlite3';
import { buildDocumentMap, resolveTargetSections, sectionAwareChunksFromMap, selectTableOfContentsEntries, sentenceAwareWindows, tabularChunks } from './DocumentMap';
import { wordsOf, poolWords, buildLexicalStats, queryWeights, weightedOverlapScore, anchorTerms, anchorCoverage, corpusAnchorsQuestion, smallPoolAnchorsQuestion, isProbeFunctionWord, type LexicalStats } from './lexicalTokens';
import { chunkerVersionOf, semanticChunks, normalizeLineEndings } from './semanticChunker';
import { resolveRerankBudgetMs, rerankBudgetFitsDeadline, type RerankSurface } from '../reranking/rerankBudget';
import { buildRerankPool, RERANK_CANDIDATE_POOL, resolveRerankPoolSize } from './rerankPool';
import { spreadOverFiles } from './spreadOverFiles';
// Round-8 (seminar-fix-2): use the SHARED 6-clause evidence rule so the hybrid
// (live) path gives the model the SAME completeness + off-topic-redirect guidance
// as the lexical path. Previously formatContext had a stale 1-sentence copy.
import {
    EVIDENCE_USE_RULE,
    retrievalDiagnosticsEnabled,
    diagLog,
    classifyDocumentQuestionShape,
    computeDocumentAnswerabilityScore,
    computeEvidenceCoverage,
    isBroadDocumentQuery,
    normalizeDocumentGroundedRetrievalQuery,
    type DocumentQuestionShape,
} from '../../llm/documentGroundedPrompt';

export interface ModeRetrievedChunk {
    sourceId: string;
    fileName: string;
    text: string;
    chunkIndex: number;
    score: number;
    ftsScore: number;
    vectorScore: number;
    trustLevel: 'untrusted_reference';
    /**
     * Cross-encoder score when this pool was reranked; absent otherwise.
     *
     * CARRIED THROUGH SINCE 2026-09-07. It was computed, used to SELECT the
     * pool, and dropped at this boundary — so every consumer that sorts
     * evidence (the V3 legacy port, the context packer) re-ordered the
     * reranker's picks by the hybrid score, and the debug event reported
     * `rerankScore: null` on a turn whose telemetry showed a billed, HTTP 200
     * rerank. Measured on a 23-turn live session with Voyage rerank-2.5-lite.
     */
    rerankScore?: number;
    /** ANCHOR_BOOST × anchor coverage² when the question named this chunk's distinctive terms; included in `score`. */
    anchorScore?: number;
    /** Structural/property answerability boost, same story as above. */
    answerabilityScore?: number;
    /** Pre-E11 answerability, read by the confidence gate only (see DocumentAnswerabilityScore.gateScore). */
    answerabilityGateScore?: number;
}

/**
 * Phase 0 (smart-retrieval rollout) — OBSERVE-ONLY retrieval-confidence signal.
 * Computed from the existing combined-score distribution of the scored
 * candidates; it does NOT change which chunks are returned. Used to measure how
 * often a low-confidence escalation gate WOULD fire, so the later local-reranker
 * thresholds can be tuned from real traffic before any behavior change ships.
 *
 * `topScore`/`secondScore` are combined scores of the best two SCORED
 * candidates (pre-dedup — for a single large doc the meaningful "is there a
 * clear best passage" margin is between two chunks of the SAME file, which
 * dedup would collapse). `lowConfidence` is the OR of `reasons`.
 */
export interface RetrievalConfidence {
    topScore: number;
    secondScore: number;
    margin: number;
    clearedCount: number;
    candidateCount: number;
    queryTokenCount: number;
    usedFallback: boolean;
    lowConfidence: boolean;
    reasons: Array<'weak_top' | 'flat_margin' | 'thin_results' | 'lexical_degraded' | 'no_candidates'>;
}

/** See ModeRetrievedContext.degradedReason. */
export type RetrievalDegradedReason = 'embedding_unavailable' | 'local_lexical' | 'hybrid_threw' | 'no_chunk_vectors';

export interface ModeRetrievedContext {
    chunks: ModeRetrievedChunk[];
    formattedContext: string;
    usedFallback: boolean;
    usedHybrid: boolean;
    /**
     * WHY this turn's ranking had no semantic arm, when it had none (2026-09-30).
     * `usedFallback` cannot say it: it is `!isEmbeddingAvailable() || localLexical`
     * and so reads FALSE when the query embed hard-failed mid-turn
     * (`hybrid_threw`) — the most common degraded case, and the one that was
     * invisible in the [V3] line. Absent = the semantic arm ran.
     * 'no_chunk_vectors' (2026-11-13): an embedder was up but no chunk had a
     * vector in the active space, so cosine scored nothing. Any reason here
     * means `usedHybrid` is false.
     */
    degradedReason?: RetrievalDegradedReason;
    /**
     * Present only when the `ragConfidenceGate` flag is on (Phase 0, observe
     * only). Optional so the default-OFF path is byte-for-byte unchanged.
     */
    confidence?: RetrievalConfidence;
}

// Index state for tracking which files have been embedded
export interface ModeReferenceIndexState {
    fileId: string;
    fileHash: string;
    indexedAt: number;
    chunkCount: number;
    /** PI v3 (W3): upload-time index lifecycle. 'ready' = chunk vectors persisted. */
    status: ModeReferenceIndexStatus;
    /** Composite embedding-space key the stored vectors were produced in. */
    embeddingSpace: string | null;
    /**
     * How many of `chunkCount` actually carry a vector.
     *
     * A partially embedded file is still `ready` — retrieval over an embedded
     * prefix plus a lexical tail beats an all-lexical file, so serving it is
     * correct. What was NOT correct was having no way to tell the two apart:
     * `ready` alone made a half-indexed file look finished, so nothing ever
     * completed it. This is the field that makes the difference visible, and
     * therefore resumable.
     */
    embeddedChunkCount: number;
}

export type ModeReferenceIndexStatus = 'pending' | 'indexing' | 'ready' | 'failed' | 'lexical_only' | 'ocr_required';

/**
 * TRUE when extracted document text is nothing but page markers/whitespace —
 * the image-only-PDF signature (measured on the first live debug run: a
 * scanned appendix extracted as "[Page 1] [Page 2]", 19 chars, was chunked,
 * EMBEDDED, and reported lexical=ready/vector=ready — a placeholder presented
 * as a searchable document). Such content must not be embedded and the file
 * must be marked OCR_REQUIRED, never READY/PARTIAL.
 */
export function isPlaceholderOnlyContent(content: string): boolean {
  const s = String(content ?? '');
  const [before, ...pages] = s.split(/\[Page \d+\]/);
  if (!pages.length) return false;
  const size = (text: string) => text.replace(/\s+/g, '').length;
  if (pages.some((page) => size(page) > 200)) return false; // asked on every question: a text ends here, mostly at page 1
  if (size(before + pages.join('')) < 40) return true;

  // A scan with a line stamped on every page ("Scanned with…", "DocuSign
  // Envelope ID…", "3 / 12") holds no more than one without (2026-12-24): it was
  // embedded, and shown as Indexed. Short pages only, and four of them: an invoice
  // in three copies says the same thing on every page too.
  if (pages.length < 4 || before.trim()) return false;
  const on = new Map<string, number>();
  const linesOf = pages.map((page) => page.split('\n').map((line) => line.trim()).filter(Boolean));
  for (const lines of linesOf) for (const line of new Set(lines)) on.set(line, (on.get(line) ?? 0) + 1);
  const own = linesOf.flat().filter((line) => on.get(line)! < pages.length * 0.6 && !/^\D{0,8}\d+(?:\D{1,4}\d+)?$/.test(line));
  return size(own.join('')) < 40;
}

const DEFAULT_TOKEN_BUDGET = 1800;
const DEFAULT_TOP_K = 6;
const CHUNK_WORDS = 140;
const CHUNK_OVERLAP = 30;
// Max chunks embedded per getEmbeddingsWithFallback call during indexing. Files
// larger than this are embedded + persisted in sub-batches so a very large doc
// (e.g. a 14k-row CSV → hundreds of chunks) doesn't exceed the pipeline's 30s
// per-call embed timeout and lose all progress. 100 aligns with the Gemini
// batchEmbedContents request cap.
const MODE_INDEX_EMBED_BATCH = Number(process.env.NATIVELY_MODE_INDEX_EMBED_BATCH) || 100;
/**
 * Most chunks a single live query may embed ephemerally (chunks with no vector
 * in the active space). Sized for "a file was uploaded a moment ago and its
 * background index has not landed" — never for "the whole corpus changed
 * space". See performHybridRetrieval for the crash this bounds.
 */
export const QUERY_EPHEMERAL_EMBED_MAX = Number(process.env.NATIVELY_QUERY_EPHEMERAL_EMBED_MAX) || 24;

/** Persisted chunk vectors kept in memory across questions (~8 KB each at 2048 dims: 10,000 ≈ 80 MB). */
export const PERSISTED_VECTOR_CACHE_MAX = 10_000;

/**
 * F22 — the LOCAL ONNX embedder needs a much smaller indexing batch.
 *
 * A cloud batch of 100 is one HTTP request and is the efficient choice there.
 * The local provider instead runs all 100 forward passes inside a single worker
 * message, so the ONNX arena grows across every one of them without the worker
 * returning to its event loop. On a large document that reliably aborts the
 * process with SIGTRAP — the same BFCArena::Extend -> posix_memalign trap class
 * as the 2026-07-06 crash, and it is a NATIVE abort, so the fault-tolerant
 * try/catch around each sub-batch below cannot catch it.
 *
 * Measured on test-fixtures/modes-corpus/thesis/institutional_thesis.pdf
 * (66 pages, 128 184 chars):
 *     batch 100 -> SIGTRAP, process dead, file unindexed
 *     batch  16 -> indexes cleanly
 *
 * Cloud batching is deliberately left at 100: this is an arena-pressure problem
 * specific to in-process inference, not a batching problem in general.
 */
const MODE_INDEX_EMBED_BATCH_LOCAL =
  Number(process.env.NATIVELY_MODE_INDEX_EMBED_BATCH_LOCAL) || 16;

/**
 * Character budget for ONE embedding request (GAP-3).
 *
 * A count alone describes the wrong thing: 32 chunks of a dense PDF and 32
 * chunks of a sparse changelog are the same batch size and an order of magnitude
 * apart in real work. The server bills tokens and the provider rate-limits
 * tokens, so a batch bounded only by item count can be small and slow or huge
 * and rate-limiting, unpredictably.
 *
 * SIZED SO IT NEVER SPLITS A NORMAL BATCH. semanticChunker targets ~350 tokens
 * (~1,400 characters), so a full 32-item batch is ~45,000 characters. An earlier
 * value of 24,000 was chosen to "keep requests small" and instead became the
 * binding constraint on every ordinary document — it cut cloud batches from 100
 * to 15, multiplying request count for no benefit and breaking the measured
 * property LocalEmbedBatchF22 exists to protect ("a CLOUD provider keeps the
 * large batch").
 *
 * 120,000 characters is roughly 30,000 tokens: comfortably above any batch the
 * chunker can produce, while still bounding the pathological case a caller could
 * construct by hand (32 inputs at the server's 32,000-char cap would otherwise be
 * over a million characters in one request).
 */
const MODE_INDEX_EMBED_BATCH_CHARS =
  Number(process.env.NATIVELY_MODE_INDEX_EMBED_BATCH_CHARS) || 120_000;

/**
 * How many files may be embedding at once, process-wide (GAP-4).
 *
 * Each file's index loop was independent, so uploading five files started five
 * concurrent batch loops against a single API key that allows 120 requests per
 * minute. Nothing bounded the total; ForegroundGate throttles by USER ACTIVITY,
 * which is a different question from how many requests are in flight.
 *
 * Two is deliberate rather than tuned-for-throughput: indexing is background
 * work whose competitor is the same app's interactive query embedding, and the
 * measured server p50 for a 32-chunk batch is ~1.2s. Two concurrent loops keep
 * the key comfortably under its limit while leaving headroom for the foreground
 * query path, which is the latency a user actually feels.
 */
const MODE_INDEX_MAX_CONCURRENT_FILES =
  Number(process.env.NATIVELY_MODE_INDEX_MAX_CONCURRENT_FILES) || 2;

/** Bounded retry for a sub-batch the SERVER said is worth retrying. */
const MODE_INDEX_BATCH_RETRIES =
  Number(process.env.NATIVELY_MODE_INDEX_BATCH_RETRIES) || 2;
const MODE_INDEX_RETRY_CAP_MS = 20_000;

/**
 * Split chunks into requests bounded by BOTH item count and characters.
 *
 * Exported for tests: the boundary rule is the thing that regresses, and it is
 * pure, so it should be verifiable without a database or a provider.
 */
export function planEmbedBatches(chunks: string[], maxItems: number, maxChars: number): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const c of chunks) {
    const len = c.length;
    // A single chunk over the budget still goes out ALONE rather than being cut:
    // the server truncates at its own per-input cap and reports it, and silently
    // splitting a semantic unit here would undo the chunker's whole purpose.
    if (current.length > 0 && (current.length >= maxItems || chars + len > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(c);
    chars += len;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Process-wide gate on concurrent file indexing. A plain counter with a waiter
 * queue — a semaphore is exactly the primitive needed and pulling in a
 * dependency for eight lines would be worse.
 */
class IndexConcurrencyGate {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async acquire(): Promise<void> {
    if (this.active < this.limit) { this.active++; return; }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active++;
  }
  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}
const indexGate = new IndexConcurrencyGate(MODE_INDEX_MAX_CONCURRENT_FILES);

/** One indexing job. `removed`: its file was deleted, so it writes and sends nothing more. */
interface IndexRun { removed: boolean }
const MIN_COMBINED_SCORE = 0.15;

const FTS_WEIGHT = 0.4;  // alpha for combined score: alpha * fts + (1-alpha) * vector
// Weight of full anchor coverage in rankScore (lexicalTokens.anchorCoverage).
// Sized against the measured noise band of the vector arm across same-shaped
// sibling sections (0.6 × ~0.13 ≈ 0.08) and the answerability boosts it must
// outrank (shape match +0.35 is shared by every sibling, so it cancels).
const ANCHOR_BOOST = ((v) => (Number.isFinite(v) && v >= 0 ? v : 0.25))(parseFloat(process.env.NATIVELY_RETRIEVAL_ANCHOR_BOOST ?? ''));   // "=0" switches it off

/**
 * F23 — the lexical fallback must NOT reuse the combined-score floor.
 *
 * `combinedScore = FTS_WEIGHT * fts + (1 - FTS_WEIGHT) * vector`, so a bare
 * `ftsScore` and a combined score are on different scales. Filtering
 * `ftsScore >= MIN_COMBINED_SCORE` requires the lexical arm alone to clear a bar
 * that was calibrated for lexical AND vector together — i.e. to do 100% of the
 * work while contributing at most FTS_WEIGHT of the scale.
 *
 * Measured consequence on a resume question whose answer IS in the corpus
 * ("How many retailers did PriceX cover?"): fts = 0.109, vector = 0.478,
 * combined = 0.330 — comfortably above the 0.15 combined floor — yet the lexical
 * path returned ZERO chunks because 0.109 < 0.15. Retrieval reported
 * `topScore: 0, reasons: ["no_candidates","lexical_degraded"]`, so uploaded
 * references were silently inert for any keyless install.
 *
 * Scaling the floor by the lexical arm's own weight keeps the same intent
 * (reject noise) on the correct scale.
 */
const MIN_LEXICAL_SCORE = MIN_COMBINED_SCORE * FTS_WEIGHT;
/** Below this many hybrid hits, token-overlapping chunks are added for the reranker (2026-09-11). */
export const THIN_RESULTS_TOPUP_BELOW = 3;
export const THIN_RESULTS_TOPUP_MAX = 8;

/** Convert a combined-scale threshold to the lexical scale. */
const toLexicalThreshold = (combinedThreshold: number): number => combinedThreshold * FTS_WEIGHT;

// ── Phase 0 confidence-gate thresholds (OBSERVE ONLY) ───────────────────────
// Tunable starting points for the low-confidence gate. These are deliberately
// CONSERVATIVE so the gate fires on a small fraction of queries; the whole
// point of Phase 0 is to emit telemetry and re-tune these from real traffic
// BEFORE any reranker escalation is wired (Phase 1). Changing them affects only
// the `lowConfidence` boolean + telemetry — never which chunks are returned.
const CONF_TOP_SCORE_FLOOR = 0.30;   // best chunk barely above the admit floor → retrieval is guessing
const CONF_MARGIN_MIN = 0.05;        // top-2 too close → no clear winner …
const CONF_CONFIDENT_FLOOR = 0.45;   // … but only count it low-confidence when the top itself isn't strong
const CONF_MIN_QUERY_TOKENS = 3;     // ignore trivially short queries for the "thin results" reason

// ── Phase 1 local-rerank widen pool (manual/follow-up only) ─────────────────
// When the gate trips, the cross-encoder reranks a WIDER candidate pool than
// the final top-K so it can rescue an answer-bearing chunk that cosine ranked
// low (the whole point — cosine over 140-word chunks is noisy at 100-page
// scale). Bounded so the local forward-pass stays in the tens-of-ms range.
// The ceiling itself now lives in rerankPool.ts, so the settings UI can read
// the same number the retriever clamps to.

// Hard cap on the per-call forward-pass batch. The 2026-07-06 SIGTRAP crash
// (BFCArena::Extend -> posix_memalign trap in onnxruntime::Add<float>::Compute)
// was triggered by a 30-pair joint-encoding forward pass on a 16GB MacBook Air
// under peak multi-ONNX + LLM streaming pressure. Splitting the pool into
// smaller sequential batches dramatically reduces peak arena growth. Cost:
// ~ceil(30/6) = 5 sequential forward passes instead of 1 — each ~tens of ms
// on a quantized cross-encoder, so the rerank step takes ~50–100ms longer
// total, well inside the retrieval budget.
const RERANK_BATCH_SIZE = 6;

// The July hotfix (keyword-only retrieval while the bundled local embedder is
// the provider and a meeting is running) can be forced back for every turn:
// NATIVELY_KEYLESS_LEXICAL_MANUAL_RETRIEVAL=1. See shouldUseLexicalForLocalManualQuery.
function keylessManualRetrievalForcedLexical(): boolean {
    const raw = String(process.env.NATIVELY_KEYLESS_LEXICAL_MANUAL_RETRIEVAL || '').trim().toLowerCase();
    return ['1', 'true', 'on', 'enabled', 'yes'].includes(raw);
}

// Escape XML special characters in text content
function escapeXmlText(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function encodePayload(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}
// Tokenizer lives in ./lexicalTokens so the two retrievers cannot drift.


// Content-aware hash using cityhash-style simple hash
// Uses polynomial rolling hash for speed and reasonable distribution
function hashContent(content: string): string {
    // Use a polynomial hash similar to what compilers do for string hashing
    // This gives different hashes for similar-but-different content
    let hash = 0;
    const str = content.slice(0, 10000); // Only hash first 10k chars for speed
    for (let i = 0; i < str.length; i++) {
        // 31 * hash + char - same as Java's String.hashCode
        hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    }
    // Include length to differentiate short vs long content with same prefix
    hash = ((hash << 5) - hash + content.length) | 0;
    // Use unsigned to avoid sign issues
    return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * The hash the index is keyed on: file content AND the chunker that produced
 * the stored chunks. See CHUNKER_VERSION — a chunker change must invalidate the
 * index, and content alone cannot express that.
 */
function indexHash(content: string): string {
    // TRIMMED HERE, not at the call sites (2026-08-29). Two of the three callers
    // hashed `file.content` raw while `indexFileInner` hashed
    // `file.content.trim()`, so any file with surrounding whitespace produced two
    // different hashes and `needsReindexing` was PERMANENTLY true — the file
    // re-chunked and re-embedded on every single launch, forever, with no error
    // and no visible symptom beyond the bill.
    //
    // Observed on a copy of a real user database: `04_competitors.csv` has one
    // trailing newline (415 chars raw, 414 trimmed) and still reported
    // needsReindex=true immediately after a successful re-index, while the two
    // PDFs — whose content happens to have no surrounding whitespace — settled
    // correctly. Predates the chunker version; `.c2` only made it cost more.
    //
    // Normalizing inside the hash rather than at each call site is the point: a
    // fourth caller cannot reintroduce the drift, and `indexFileInner` passing
    // already-trimmed content stays correct because trim is idempotent.
    const text = (content || '').trim();
    return `${hashContent(text)}.c${chunkerVersionOf(text)}`;
}

interface ChunkCandidate {
    sourceId: string;
    fileName: string;
    text: string;
    chunkIndex: number;
    ftsScore: number;
    vectorScore: number;
    /**
     * Phase 1: cross-encoder relevance logit, present ONLY on candidates that
     * went through the local rerank escalation. When set, dedup/budget order by
     * it instead of the combined cosine/FTS score. Undefined on the default
     * path (rerank off / high-confidence) so the legacy ordering is unchanged.
     */
    rerankScore?: number;
    answerabilityScore?: number;
    /** Pre-E11 answerability, read by the confidence gate only (see DocumentAnswerabilityScore.gateScore). */
    answerabilityGateScore?: number;
    /**
     * ANCHOR_BOOST × (coverage of the query's rare terms)² — see
     * lexicalTokens.anchorCoverage. Part of rankScore and of admission; absent
     * when the query has no rare term or the pool is too small for idf.
     */
    anchorScore?: number;
    answerabilityBoosts?: string[];
    answerabilityPenalties?: string[];
}

export class ModeHybridRetriever {
    private embeddingPipeline: EmbeddingPipeline;
    private vectorStore: VectorStore;
    private db: Database.Database;
    // Per-file chunk cache keyed by file id. Chunking a reference file is pure and
    // deterministic for a given content, but getModeFileChunks() re-ran chunkText()
    // on every query (audit finding #8). Cache the chunk text keyed by content hash
    // so repeated questions against the same unchanged file skip the re-chunk; a
    // changed file (hash mismatch) re-chunks and refreshes the entry. Invalidated
    // on removeFileIndex/removeFile. Bounded only by the number of reference files,
    // which is already a small, user-curated set.
    private chunkCache = new Map<string, { hash: string; chunks: string[] }>();

    /**
     * Phase 1: injectable cross-encoder reranker. Defaults to the lazy
     * `getLocalReranker()` singleton in production; tests inject a fake so the
     * rerank wiring is verifiable without loading the (unbundled) ONNX model.
     */
    private rerankerOverride: { rerank: (q: string, passages: string[]) => Promise<Array<{ index: number; score: number }> | null> } | null = null;

    constructor(db: Database.Database, vectorStore: VectorStore, embeddingPipeline: EmbeddingPipeline) {
        this.db = db;
        this.vectorStore = vectorStore;
        this.embeddingPipeline = embeddingPipeline;
        this.ensureIndexTable();
    }

    /** Test-only: inject a fake reranker (bypasses the ONNX model load). */
    public __setRerankerForTests(r: { rerank: (q: string, passages: string[]) => Promise<Array<{ index: number; score: number }> | null> } | null): void {
        this.rerankerOverride = r;
    }

    /**
     * Ensure the mode_reference_index_state table exists
     */
    private ensureIndexTable(): void {
        try {
            this.db.exec(`
                CREATE TABLE IF NOT EXISTS mode_reference_index_state (
                    file_id TEXT PRIMARY KEY,
                    file_hash TEXT NOT NULL,
                    indexed_at INTEGER NOT NULL,
                    chunk_count INTEGER NOT NULL DEFAULT 0
                );
            `);
            // PI v3 (W3): persisted chunk text + vectors so the hot path embeds
            // ONLY the query. embedding BLOB is a Float32Array buffer;
            // embedding_space is the composite `${name}:${model}:${dims}` key —
            // vectors are only comparable within the same space (the v1→v2
            // migration trap), so retrieval must check it before cosine.
            this.db.exec(`
                CREATE TABLE IF NOT EXISTS mode_reference_chunks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    file_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    embedding BLOB,
                    embedding_space TEXT,
                    created_at INTEGER NOT NULL,
                    UNIQUE(file_id, chunk_index)
                );
                CREATE INDEX IF NOT EXISTS idx_mode_ref_chunks_file ON mode_reference_chunks(file_id);
            `);
            // Older installs created index_state without the lifecycle columns.
            for (const col of [
                "ALTER TABLE mode_reference_index_state ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'",
                'ALTER TABLE mode_reference_index_state ADD COLUMN embedding_space TEXT',
                // How many of chunk_count actually carry a vector. Without it a
                // PARTIALLY embedded file is indistinguishable from a complete
                // one — both are `ready` — so nothing could detect the condition,
                // let alone resume it. Defaults to 0; a row written before this
                // column existed is treated as "unknown", see getIndexState.
                'ALTER TABLE mode_reference_index_state ADD COLUMN embedded_chunk_count INTEGER NOT NULL DEFAULT 0',
            ]) {
                try { this.db.exec(col); } catch { /* column exists */ }
            }
        } catch (e) {
            console.warn('[ModeHybridRetriever] Failed to create index state table:', e);
        }
    }

    /**
     * Check if a file needs re-indexing by comparing its content hash
     */
    private getIndexState(fileId: string): ModeReferenceIndexState | null {
        try {
            const row = this.db.prepare(
                'SELECT file_id, file_hash, indexed_at, chunk_count, status, embedding_space, embedded_chunk_count FROM mode_reference_index_state WHERE file_id = ?'
            ).get(fileId) as any;
            if (!row) return null;
            return {
                fileId: row.file_id,
                fileHash: row.file_hash,
                indexedAt: row.indexed_at,
                chunkCount: row.chunk_count,
                status: (row.status as ModeReferenceIndexStatus) || 'pending',
                embeddingSpace: row.embedding_space ?? null,
                embeddedChunkCount: typeof row.embedded_chunk_count === 'number' ? row.embedded_chunk_count : 0,
            };
        } catch (e) {
            return null;
        }
    }

    /**
     * Update the index state for a file after embedding its chunks
     */
    private updateIndexState(fileId: string, contentHash: string, chunkCount: number, status: ModeReferenceIndexStatus = 'ready', embeddingSpace: string | null = null, embeddedChunkCount: number = 0): void {
        this.dropPersistedVectors(fileId);
        try {
            this.db.prepare(`
                INSERT OR REPLACE INTO mode_reference_index_state (file_id, file_hash, indexed_at, chunk_count, status, embedding_space, embedded_chunk_count)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(fileId, contentHash, Date.now(), chunkCount, status, embeddingSpace, embeddedChunkCount);
        } catch (e) {
            console.warn('[ModeHybridRetriever] Failed to update index state:', e);
        }
    }

    /**
     * Remove index state for a deleted file
     */
    private removeIndexState(fileId: string): void {
        this.dropPersistedVectors(fileId);
        try {
            this.db.prepare('DELETE FROM mode_reference_index_state WHERE file_id = ?').run(fileId);
        } catch (e) {
            console.warn('[ModeHybridRetriever] Failed to remove index state:', e);
        }
    }

    // ── PI v3 (W3): upload-time indexing ──────────────────────────────────

    /** Public view of a file's index status (for the Modes Manager UI badge). */
    public getFileIndexStatus(fileId: string): { status: ModeReferenceIndexStatus; chunkCount: number; embeddedChunkCount: number } {
        const state = this.getIndexState(fileId);
        if (!state) return { status: 'pending', chunkCount: 0, embeddedChunkCount: 0 };
        // A space mismatch means the stored vectors are unusable with the
        // current provider — report as pending so the UI shows re-indexing.
        const activeSpace = this.embeddingPipeline.getActiveSpaceKey?.();
        // Unless a stand-in is only covering for the primary those vectors are
        // in: they are kept, not re-indexed (isKeptForPrimary), so "pending"
        // would be a badge that never resolves until the primary returns, and
        // then flips back by itself.
        if (state.status === 'ready' && activeSpace && state.embeddingSpace !== activeSpace
            && !this.isKeptForPrimary(state, null, activeSpace)) {
            return { status: 'pending', chunkCount: state.chunkCount, embeddedChunkCount: 0 };
        }
        // A file whose tail never embedded is reported as pending for exactly the
        // reason a space-mismatched one is: ModesManager.prewarmModeReferenceIndex
        // re-indexes everything that is not `ready`, so `ready` is the one answer
        // that guarantees nobody ever finishes it. Reporting the true state is
        // what turns "a 429 cost this file its tail forever" into "the next mode
        // activation completes it".
        if (state.status === 'ready' && state.chunkCount > 0 && state.embeddedChunkCount < state.chunkCount) {
            return { status: 'pending', chunkCount: state.chunkCount, embeddedChunkCount: state.embeddedChunkCount };
        }
        return { status: state.status, chunkCount: state.chunkCount, embeddedChunkCount: state.embeddedChunkCount };
    }

    /**
     * Whether a file's vectors are held for the primary embedder while a
     * stand-in covers for it: some are stored, in a space that is not the
     * active one, for this content (when `contentHash` is given).
     */
    private isKeptForPrimary(
        state: { fileHash: string; embeddingSpace: string | null; embeddedChunkCount: number } | null,
        contentHash: string | null,
        activeSpace: string | null | undefined,
    ): boolean {
        if (!state || !state.embeddingSpace || !activeSpace || state.embeddingSpace === activeSpace) return false;
        if (state.embeddedChunkCount <= 0) return false;
        if (contentHash !== null && state.fileHash !== contentHash) return false;
        return this.embeddingPipeline.isRunningOnStandIn?.() === true;
    }

    /**
     * Chunk + embed + persist one reference file's vectors. Called at UPLOAD
     * time (fire-and-forget from the IPC handler) and at mode ACTIVATION
     * (prewarm), so the per-question hot path only ever embeds the query.
     *
     * Idempotent: re-indexes only when the content hash or the embedding space
     * changed. Serialized per file via an in-flight map (a double upload or
     * upload+activate race embeds once). Never throws — a failure records
     * status 'failed' (embedding outage → 'lexical_only') and retrieval
     * degrades to lexical for that file.
     */
    private inflightIndex = new Map<string, { job: Promise<void>; run: IndexRun }>();

    /**
     * Files the user deleted. Their ids are never used again, and a prewarm or
     * retry pass that read its list before the delete still comes to them.
     */
    private removedFiles = new Set<string>();

    // T13 / D4.6 — "at session start, re-embed any file whose vectors sit in a
    // non-primary space" is ALREADY IMPLEMENTED, and a second implementation was
    // written here before that was checked. `getFileIndexStatus` reports a
    // space-mismatched file as `pending` (see above), and
    // `ModesManager.prewarmModeReferenceIndex` re-indexes every file that is not
    // `ready` on mode activation. So the repair already runs; adding a parallel
    // path would have been a documented method with no caller.
    //
    // The gap that WAS real is upstream, and is fixed in EmbeddingPipeline:
    // ingestion used to write vectors into the fallback space on the first
    // rate-limit burst, which is how a file became permanently MiniLM-indexed.
    // It now refuses to write to a non-primary space below the promotion
    // threshold, so there is nothing for a repair pass to find.

    public async indexFile(file: ModeReferenceFile): Promise<void> {
        if (this.removedFiles.has(file.id)) return;
        const existing = this.inflightIndex.get(file.id);
        if (existing) return existing.job;
        const run: IndexRun = { removed: false };
        // Bounded process-wide (GAP-4). Five simultaneous uploads used to start
        // five independent batch loops against one API key; the gate makes the
        // extra ones wait rather than compete, and the single-flight map above
        // still collapses a double-upload of the SAME file to one job.
        const job = (async () => {
            await indexGate.acquire();
            try { await this.indexFileInner(file, run); }
            finally { indexGate.release(); }
        })().finally(() => { if (this.inflightIndex.get(file.id)?.run === run) this.inflightIndex.delete(file.id); });
        this.inflightIndex.set(file.id, { job, run });
        return job;
    }

    /**
     * Embed one sub-batch, retrying only what the SERVER says is retryable.
     *
     * The index path had no retry at all: any failure abandoned the rest of the
     * file. That was survivable when a failure was assumed fatal, but the server
     * now distinguishes a rate limit (retryable, with a Retry-After it got from
     * the provider) from a permanent rejection — so abandoning a whole document
     * because the provider was briefly busy is simply wrong.
     *
     * Bounded and jittered: at most MODE_INDEX_BATCH_RETRIES attempts, honouring
     * Retry-After up to a cap, with jitter so N files resuming after the same
     * rate limit do not retry in lockstep and re-create it.
     */
    private async embedSubBatchWithRetry(
        slice: string[],
        label: string,
        run: IndexRun,
    ): Promise<{ embeddings: number[][]; space: string | null }> {
        let lastErr: any = null;
        for (let attempt = 0; attempt <= MODE_INDEX_BATCH_RETRIES; attempt++) {
            if (run.removed) break;   // deleted during the wait below: its text is not sent again
            try {
                const result = await this.embeddingPipeline.getEmbeddingsWithFallback(slice);
                if (!Array.isArray(result.embeddings) || result.embeddings.length !== slice.length) {
                    throw new Error(`returned ${result.embeddings?.length ?? 'none'} vectors for ${slice.length} chunks`);
                }
                return { embeddings: result.embeddings, space: result.space };
            } catch (err: any) {
                lastErr = err;
                // `retryable === false` is the server's explicit verdict on a
                // permanent rejection. Anything undefined is treated as
                // retryable, which is the pre-existing assumption.
                if (err?.retryable === false || err?.permanentAuthFailure) throw err;
                if (attempt >= MODE_INDEX_BATCH_RETRIES) break;
                const declared = Number(err?.retryAfter) > 0 ? Number(err.retryAfter) * 1000 : null;
                const backoff = declared ?? Math.min(1000 * Math.pow(2, attempt), MODE_INDEX_RETRY_CAP_MS);
                const wait = Math.min(backoff, MODE_INDEX_RETRY_CAP_MS) * (0.75 + Math.random() * 0.5);
                console.warn(`[ModeHybridRetriever] ${label}: embed attempt ${attempt + 1} failed (${err?.message ?? err}); retrying in ${Math.round(wait)}ms`);
                await new Promise((r) => setTimeout(r, wait));
            }
        }
        throw lastErr;
    }

    /**
     * `run.removed` is asked after every wait: the file may have been deleted
     * meanwhile, and whatever is written then puts its text back for good
     * (2026-12-24: 960 of 1,200 paragraphs of a deleted file were).
     */
    private async indexFileInner(file: ModeReferenceFile, run: IndexRun): Promise<void> {
        if (run.removed) return;
        const content = (file.content || '').trim();
        if (!content) return;
        // Versioned (T9): this is the value compared against the stored state, so
        // it must agree with `needsReindexing`/`markIndexed` or a chunker change
        // would be detected in one place and ignored in the other.
        const contentHash = indexHash(content);
        const activeSpace = this.embeddingPipeline.getActiveSpaceKey?.() ?? null;

        const state = this.getIndexState(file.id);
        // Up to date means fully embedded, not merely `ready`.
        //
        // A sub-batch failure (a 429, a timeout) keeps the embedded prefix, stores
        // the tail as lexical-only and marks the file `ready` — deliberately, since
        // a partly-vectorised file retrieves better than an all-lexical one. But
        // `ready` was ALSO the skip condition here, and
        // ModesManager.prewarmModeReferenceIndex only re-indexes files that are not
        // `ready`. So the tail this code's own comment promised a later retry would
        // finish was unreachable by every path that could have finished it: one
        // rate limit left a large file permanently half-indexed, until its content
        // or the embedding model changed.
        //
        // Requiring embeddedChunkCount to have caught up closes that. Rows written
        // before the column existed report 0, which reads as "unknown" and costs at
        // most one re-index of an already-complete file — the safe direction.
        const fullyEmbedded = !!state
            && state.embeddedChunkCount >= state.chunkCount
            && state.chunkCount > 0;
        if (state && state.status === 'ready' && state.fileHash === contentHash
            && state.embeddingSpace === activeSpace && fullyEmbedded) {
            return; // up to date
        }
        // OCR_REQUIRED is terminal for this content hash — re-running cannot
        // conjure text out of an image-only PDF, and prewarm must not loop on it.
        if (state && state.status === 'ocr_required' && state.fileHash === contentHash) {
            return;
        }
        // Never migrate a file INTO a stand-in's space (EmbeddingPipeline
        // .isRunningOnStandIn). Vectors already in the primary's space stay where
        // they are and are used again the moment it is back; re-indexing here
        // deleted them, re-embedded at the stand-in's width, and reversed it all
        // after the demotion. Files with nothing embedded yet still index now.
        if (this.isKeptForPrimary(state, contentHash, activeSpace)) {
            return;
        }

        const chunks = this.chunkText(content);
        if (chunks.length === 0) return;

        // Context-debug ingest event (observability only, 2026-08-01): reports
        // what THIS pipeline computed — chunk/embed counts, page counts from
        // the extractor, terminal index state. Level 'off' costs one call.
        const ingestT0 = Date.now();
        const emitIngestDebug = (indexState: string, embeddedCount: number, errorMessage?: string): void => {
            try {
                const { emitModeFileIngestDebug } = require('../../context-intelligence/debug/ingest-debug');
                emitModeFileIngestDebug({
                    fileId: file.id,
                    fileName: file.fileName,
                    modeId: (file as { modeId?: string }).modeId,
                    characters: content.length,
                    expectedPages: (file as { pageCount?: number }).pageCount,
                    parsedPages: (file as { extractedPageCount?: number }).extractedPageCount,
                    chunkCount: chunks.length,
                    embeddedChunkCount: embeddedCount,
                    embeddingSpace: activeSpace,
                    indexState,
                    totalMs: Date.now() - ingestT0,
                    errorMessage,
                });
            } catch { /* debug logging must never affect indexing */ }
        };

        // Image-only / unparsed PDF: the "text" is page markers only. Embedding
        // it manufactures a fake searchable document (measured, lastrun.md);
        // mark OCR_REQUIRED instead and skip embedding entirely. Retrieval may
        // still surface the placeholder lexically, where the property gate
        // already grades it unsupporting — but no vectors, no READY, and the
        // ingest event says exactly why the file cannot answer anything.
        if (isPlaceholderOnlyContent(content)) {
            const wrote = this.persistChunks(file.id, chunks, null, null);
            // A failed write means the chunk TEXT is absent too, so even lexical
            // retrieval has nothing. 'failed' is retried; 'ocr_required' is terminal.
            this.updateIndexState(file.id, contentHash, chunks.length, wrote ? 'ocr_required' : 'failed', null, 0);
            console.warn(`[ModeHybridRetriever] "${file.fileName}": no searchable text extracted (image-only PDF?) — marked OCR_REQUIRED; the file cannot be searched until it has text.`);
            emitIngestDebug('ocr_required', 0, 'no searchable text extracted — image-only or scanned PDF');
            return;
        }

        // INDEXING may block on a lazy model load; a live QUERY may not.
        //
        // The bundled local provider is assigned before its ONNX session is
        // built, and reports isLoaded()=false until the first embed. Without
        // this, indexing saw isEmbeddingAvailable()=false, marked the file
        // `lexical_only`, and never performed the embed that would have loaded
        // the model — so the retry path hit the same gate forever. Reproduced
        // live 2026-09-21: `embedded 0/9 chunks`, no model load in the worker.
        //
        // Deliberately NOT applied to retrieve(): stalling a live turn on a
        // cold model load is exactly what isLoaded() exists to prevent.
        // Optional-called so a pipeline double without the method is unaffected.
        if (!this.isEmbeddingAvailable() && activeSpace) {
            try {
                await (this.embeddingPipeline as {
                    ensureProviderLoaded?: (ms?: number) => Promise<boolean>;
                }).ensureProviderLoaded?.();
            } catch { /* fall through to lexical_only below */ }
            if (run.removed) return;
        }

        if (!this.isEmbeddingAvailable() || !activeSpace) {
            // No embedder: persist chunk TEXT (lexical retrieval still wins a
            // re-chunk per query) and mark lexical_only so prewarm retries later.
            const wrote = this.persistChunks(file.id, chunks, null, null);
            this.updateIndexState(file.id, contentHash, chunks.length, wrote ? 'lexical_only' : 'failed', null, 0);
            emitIngestDebug('lexical_only', 0);
            return;
        }

        // A re-index under a DIFFERENT hash starts by dropping the old rows (review
        // finding, reproduced 2026-09-20). This line writes the NEW hash before any
        // vector exists, so from here on `needsReindexing()` is false — and for as
        // long as the job ran (or forever, if it then failed) every query paired
        // the OLD vectors with the NEW chunks again: the stale-index gate protected
        // exactly one query. With the rows gone there is nothing stale to load;
        // those chunks are embedded for the turn or scored lexically, as for any
        // file that is still indexing.
        const previous = this.getIndexState(file.id);
        if (previous && previous.fileHash !== contentHash) {
            try { this.db.prepare('DELETE FROM mode_reference_chunks WHERE file_id = ?').run(file.id); this.chunkCache.delete(file.id); this.dropPersistedVectors(file.id); }
            catch (e) { console.warn('[ModeHybridRetriever] could not clear a stale index before re-indexing:', e); }
        }
        // Pick up where a stopped run left off. A rate limit mid-file keeps the
        // embedded prefix (the partial branch below), and every retry used to
        // embed the file again from chunk 0 — so it met the same rate limit at
        // the same place, and 30 PDFs spent hours re-buying the same vectors.
        // The same document uploaded to two modes is two file ids with one
        // content hash. Each used to be embedded on its own, so the user paid
        // twice for identical vectors. Seed this file from the copy that has the
        // most of them; loadResumablePrefix then checks every reused row's text.
        const ownPrefix = previous && previous.fileHash === contentHash && previous.embeddingSpace === activeSpace
            && previous.chunkCount === chunks.length ? previous.embeddedChunkCount : 0;
        const seeded = this.seedFromIdenticalFile(file.id, contentHash, activeSpace, chunks.length, ownPrefix);
        const resumeState = seeded ? this.getIndexState(file.id) : previous;
        const resumeVectors = this.loadResumablePrefix(file.id, resumeState, contentHash, activeSpace, chunks);
        this.updateIndexState(file.id, contentHash, chunks.length, 'indexing', activeSpace, resumeVectors.length);
        try {
            // Large files (e.g. a 14k-row CSV → hundreds of chunks) can't be embedded
            // in ONE call: the pipeline wraps a single getEmbeddingsWithFallback in a
            // 30s timeout, so a big corpus times out all-or-nothing. Embed + persist in
            // bounded sub-batches so each has its own budget.
            // F22: provider-aware batch. The local ONNX path must stay small or a
            // large document takes the whole process down with a native SIGTRAP.
            const activeProvider = this.embeddingPipeline.getActiveProviderName?.();
            const configuredBatch = activeProvider === 'local'
                ? MODE_INDEX_EMBED_BATCH_LOCAL
                : MODE_INDEX_EMBED_BATCH;
            // Never exceed the provider's own per-request ceiling. The Natively
            // transport caps at 32 (the server refuses more) and SPLITS anything
            // larger into sequential round trips — all of which then share the
            // pipeline's single 30s deadline, and all of which are discarded
            // together when any one fails. Sizing to the ceiling makes one
            // sub-batch exactly one upstream request, so a failure costs the 32
            // chunks that actually failed instead of the 100 that were sent.
            const providerMax = this.embeddingPipeline.getActiveProviderMaxBatch?.();
            const INDEX_BATCH = providerMax && providerMax > 0
                ? Math.min(configuredBatch, providerMax)
                : configuredBatch;
            const resumeAt = resumeVectors.length;
            if (resumeAt > 0) console.log(`[ModeHybridRetriever] ${file.fileName}: resuming at chunk ${resumeAt}/${chunks.length}`);
            const plan = planEmbedBatches(chunks.slice(resumeAt), INDEX_BATCH, MODE_INDEX_EMBED_BATCH_CHARS);
            if (plan.length === 1 && resumeAt === 0) {
                const result = await this.embedSubBatchWithRetry(chunks, file.fileName, run);
                if (run.removed) return;
                const embeddings = result.embeddings;
                const wrote = this.persistChunks(file.id, chunks, embeddings, result.space);
                // Derived from the rows, not from what the loop believed it had.
                const stored = wrote ? this.countPersistedVectors(file.id, result.space) : 0;
                if (!wrote || stored === 0) {
                    this.updateIndexState(file.id, contentHash, chunks.length, 'failed', null, 0);
                    emitIngestDebug('failed', 0, 'chunk persistence failed — nothing was written');
                    console.warn(`[ModeHybridRetriever] ${file.fileName}: embedding succeeded but persistence did not; marked failed so it is retried rather than reported ready over zero rows.`);
                } else {
                    this.updateIndexState(file.id, contentHash, chunks.length, 'ready', result.space, stored);
                    emitIngestDebug('ready', stored);
                }
            } else {
                // FAULT-TOLERANT batched indexing: a mid-file sub-batch failure (429
                // rotation exhausted, timeout) must NOT discard the chunks already
                // embedded. We embed the leading vectors we CAN, persist them (with
                // the remaining chunks kept as lexical-only text), and mark the file
                // 'ready' as long as a meaningful fraction embedded — a partially
                // vectorized large CSV massively outperforms an all-lexical one.
                const embeddedVectors: number[][] = [...resumeVectors];
                let embeddingSpace: string | null = resumeVectors.length > 0 ? activeSpace : null;
                let failedOffset = -1;
                for (const slice of plan) {
                    const start = embeddedVectors.length;
                    try {
                        const result = await this.embedSubBatchWithRetry(slice, file.fileName, run);
                        if (run.removed) return;
                        // One file, one space. A sustained outage can promote the
                        // fallback between two sub-batches; its vectors used to be
                        // appended to the primary's and the whole file stored under
                        // whichever space came last. Stop at the switch instead:
                        // the prefix keeps its own space, the tail stays lexical,
                        // and the resume above finishes it in the right space.
                        if (embeddingSpace && result.space !== embeddingSpace) {
                            failedOffset = start;
                            console.warn(`[ModeHybridRetriever] ${file.fileName}: embedding space changed at offset ${start} (${embeddingSpace} → ${result.space}); keeping ${embeddedVectors.length} embedded + rest lexical.`);
                            break;
                        }
                        embeddedVectors.push(...result.embeddings);
                        embeddingSpace = result.space;
                        // Checkpoint every sub-batch as it lands. The vectors used
                        // to live only in this array until the file finished, so a
                        // quit, crash or power loss mid-file threw away everything
                        // already paid for, left the row at 'indexing' with the
                        // count it started with, and the launch sweep bought the
                        // whole prefix again (customer report 2026-11-30: the same
                        // batches billed again after relaunches until the quota
                        // ran out). loadResumablePrefix resumes from this count.
                        if (this.checkpointSubBatch(file.id, chunks, start, result.embeddings, embeddingSpace)) {
                            this.updateIndexState(file.id, contentHash, chunks.length, 'indexing', embeddingSpace, embeddedVectors.length);
                        }
                        console.log(`[ModeHybridRetriever] ${file.fileName}: embedded ${embeddedVectors.length}/${chunks.length} chunks`);
                    } catch (batchErr) {
                        if (run.removed) return;
                        failedOffset = start;
                        console.warn(`[ModeHybridRetriever] ${file.fileName}: sub-batch at offset ${start} failed after retries (${batchErr instanceof Error ? batchErr.message : batchErr}); keeping ${embeddedVectors.length} embedded + rest lexical. embedded_chunk_count makes the tail resumable.`);
                        break;
                    }
                }
                const embeddedCount = embeddedVectors.length;
                if (embeddedCount === 0) {
                    // Nothing embedded — lexical only, mark failed so a later prewarm retries.
                    this.persistChunks(file.id, chunks, null, null);
                    // Already 'failed'; a persistence failure on top changes nothing.
                    this.updateIndexState(file.id, contentHash, chunks.length, 'failed', null, 0);
                    emitIngestDebug('failed', 0, `embedding failed at offset ${failedOffset}`);
                } else if (embeddedCount === chunks.length) {
                    const wroteAll = this.persistChunks(file.id, chunks, embeddedVectors, embeddingSpace);
                    const storedAll = wroteAll ? this.countPersistedVectors(file.id, embeddingSpace) : 0;
                    if (storedAll === 0) {
                        this.updateIndexState(file.id, contentHash, chunks.length, 'failed', null, 0);
                        emitIngestDebug('failed', 0, 'chunk persistence failed — nothing was written');
                    } else {
                        this.updateIndexState(file.id, contentHash, chunks.length, 'ready', embeddingSpace, storedAll);
                        emitIngestDebug('ready', storedAll);
                    }
                } else {
                    // Partial: persist the embedded prefix WITH vectors, and the tail as
                    // lexical-only text. persistChunks reads embeddings[i] per row and
                    // stores a null blob where the vector is absent, so a padded array
                    // (vectors for the prefix, null for the tail) gives a mixed index.
                    const padded = chunks.map((_, i) => (i < embeddedCount ? embeddedVectors[i] : null)) as unknown as number[][];
                    const wrotePartial = this.persistChunks(file.id, chunks, padded, embeddingSpace);
                    const storedPartial = wrotePartial ? this.countPersistedVectors(file.id, embeddingSpace) : 0;
                    // 'ready' — retrieval works over the embedded prefix + lexical
                    // tail. Recording the DERIVED count is what makes the promised
                    // follow-up possible: the skip check above and
                    // prewarmModeReferenceIndex both then see this file as
                    // unfinished. A failed write records nothing embedded, so the
                    // file is retried rather than frozen mid-way.
                    if (storedPartial === 0) {
                        this.updateIndexState(file.id, contentHash, chunks.length, 'failed', null, 0);
                        emitIngestDebug('failed', 0, 'chunk persistence failed — nothing was written');
                    } else {
                        this.updateIndexState(file.id, contentHash, chunks.length, 'ready', embeddingSpace, storedPartial);
                        console.log(`[ModeHybridRetriever] ${file.fileName}: partial index READY (${storedPartial}/${chunks.length} vectors, tail lexical; failed@${failedOffset})`);
                        emitIngestDebug('ready', storedPartial, `embedding stopped at offset ${failedOffset}; tail lexical-only`);
                    }
                }
            }
        } catch (e) {
            if (run.removed) return;
            console.warn(`[ModeHybridRetriever] indexFile failed for ${file.fileName}:`, e instanceof Error ? e.message : e);
            // Sub-batches checkpointed before the throw are paid for. Rewriting
            // the file as lexical-only here deleted them, and the retry bought
            // them again; keep them and record how many, so the retry resumes.
            const kept = this.keepCheckpointOnFailure(file.id, contentHash, chunks);
            if (kept > 0) {
                emitIngestDebug('failed', 0, `${e instanceof Error ? e.message : String(e)} (kept ${kept} embedded chunks for the retry)`);
                return;
            }
            // Keep the chunk text for lexical retrieval; mark failed for retry.
            this.persistChunks(file.id, chunks, null, null);
            this.updateIndexState(file.id, contentHash, chunks.length, 'failed', null, 0);
            emitIngestDebug('failed', 0, e instanceof Error ? e.message : String(e));
        }
    }

    /**
     * The vectors a stopped run already stored for this file, in chunk order,
     * when they can be reused as they are: same content hash, same space, a
     * contiguous prefix from chunk 0 whose text still matches the chunker's
     * output. Anything else returns [] and the file is embedded from the start.
     */
    private loadResumablePrefix(
        fileId: string,
        state: ModeReferenceIndexState | null,
        contentHash: string,
        activeSpace: string | null,
        chunks: string[],
    ): number[][] {
        if (!state || !activeSpace) return [];
        if (state.fileHash !== contentHash || state.embeddingSpace !== activeSpace) return [];
        if (state.chunkCount !== chunks.length) return [];
        const want = state.embeddedChunkCount;
        // A COMPLETE prefix is reusable too: a run whose vectors all landed but
        // whose final write threw, or a file seeded from an identical copy. The
        // batch loop then has nothing to embed and goes straight to the write.
        if (want <= 0 || want > chunks.length) return [];
        try {
            const rows = this.db.prepare(`
                SELECT chunk_index, text, embedding FROM mode_reference_chunks
                WHERE file_id = ? AND embedding IS NOT NULL AND embedding_space = ?
                ORDER BY chunk_index LIMIT ?
            `).all(fileId, activeSpace, want) as Array<{ chunk_index: number; text: string; embedding: Buffer }>;
            if (rows.length !== want) return [];
            const out: number[][] = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                if (row.chunk_index !== i || row.text !== chunks[i]) return [];
                const buf = row.embedding;
                out.push(Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)));
            }
            return out;
        } catch (e) {
            console.warn('[ModeHybridRetriever] could not read the stored prefix; embedding from the start:', e);
            return [];
        }
    }

    /**
     * Write a file's chunks (and vectors, where present) in one transaction.
     *
     * Returns whether the write actually landed. It used to return void and
     * swallow the exception, which meant a failed transaction — a locked
     * database, a full disk — was followed immediately by updateIndexState
     * marking the file `ready` with a full embedded count over ZERO rows. The
     * file then reported itself completely indexed and retrieved nothing, and
     * once the skip condition started checking embeddedChunkCount that lie
     * satisfied it, so nothing ever revisited the file.
     *
     * The caller must not record success it did not get.
     */
    private persistChunks(fileId: string, chunks: string[], embeddings: number[][] | null, space: string | null): boolean {
        this.dropPersistedVectors(fileId);
        try {
            const del = this.db.prepare('DELETE FROM mode_reference_chunks WHERE file_id = ?');
            const ins = this.db.prepare(`
                INSERT INTO mode_reference_chunks (file_id, chunk_index, text, embedding, embedding_space, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
            `);
            const txn = this.db.transaction(() => {
                del.run(fileId);
                const now = Date.now();
                for (let i = 0; i < chunks.length; i++) {
                    const vec = embeddings?.[i];
                    const blob = vec ? Buffer.from(new Float32Array(vec).buffer) : null;
                    ins.run(fileId, i, chunks[i], blob, vec ? space : null, now);
                }
            });
            txn();
            return true;
        } catch (e) {
            console.warn('[ModeHybridRetriever] persistChunks failed:', e);
            return false;
        }
    }

    /**
     * Write one embedded sub-batch (chunks `start` .. `start + vectors.length - 1`)
     * while the file is still indexing, so a run that dies part-way keeps what it
     * paid for. Touches only those rows: rewriting the whole file per batch would
     * be quadratic on a file of thousands of chunks. The final persistChunks
     * still rewrites every row once the file ends.
     *
     * Returns whether the rows landed; on false the caller leaves the checkpoint
     * count where it was, so a resume never trusts vectors that are not there
     * (loadResumablePrefix also re-reads and checks every row it reuses).
     */
    private checkpointSubBatch(fileId: string, chunks: string[], start: number, vectors: number[][], space: string | null): boolean {
        if (!space || vectors.length === 0) return false;
        try {
            const upsert = this.db.prepare(`
                INSERT INTO mode_reference_chunks (file_id, chunk_index, text, embedding, embedding_space, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(file_id, chunk_index) DO UPDATE SET
                    text = excluded.text, embedding = excluded.embedding,
                    embedding_space = excluded.embedding_space, created_at = excluded.created_at
            `);
            const txn = this.db.transaction(() => {
                const now = Date.now();
                for (let k = 0; k < vectors.length; k++) {
                    const i = start + k;
                    upsert.run(fileId, i, chunks[i], Buffer.from(new Float32Array(vectors[k]).buffer), space, now);
                }
            });
            txn();
            this.dropPersistedVectors(fileId);
            return true;
        } catch (e) {
            console.warn('[ModeHybridRetriever] checkpointSubBatch failed (the file still completes; only crash-resume is lost):', e);
            return false;
        }
    }

    /**
     * Copy the embedded prefix of another file with the SAME content hash, space
     * and chunk count into this one, when it has more than this file already
     * has. Returns whether anything was copied (the state row then reads
     * 'indexing' with the copied count). Local rows only: no network, no cost.
     */
    private seedFromIdenticalFile(fileId: string, contentHash: string, activeSpace: string | null, chunkCount: number, ownPrefix: number): boolean {
        if (!activeSpace || chunkCount <= 0) return false;
        try {
            const donor = this.db.prepare(`
                SELECT file_id, embedded_chunk_count AS n FROM mode_reference_index_state
                WHERE file_hash = ? AND embedding_space = ? AND chunk_count = ? AND file_id != ? AND embedded_chunk_count > ?
                ORDER BY embedded_chunk_count DESC LIMIT 1
            `).get(contentHash, activeSpace, chunkCount, fileId, ownPrefix) as { file_id: string; n: number } | undefined;
            if (!donor) return false;
            const txn = this.db.transaction(() => {
                this.db.prepare(`
                    INSERT INTO mode_reference_chunks (file_id, chunk_index, text, embedding, embedding_space, created_at)
                    SELECT ?, chunk_index, text, embedding, embedding_space, ? FROM mode_reference_chunks
                    WHERE file_id = ? AND embedding IS NOT NULL AND embedding_space = ? AND chunk_index < ?
                    ON CONFLICT(file_id, chunk_index) DO UPDATE SET
                        text = excluded.text, embedding = excluded.embedding,
                        embedding_space = excluded.embedding_space, created_at = excluded.created_at
                `).run(fileId, Date.now(), donor.file_id, activeSpace, donor.n);
            });
            txn();
            this.dropPersistedVectors(fileId);
            this.updateIndexState(fileId, contentHash, chunkCount, 'indexing', activeSpace, donor.n);
            console.log(`[ModeHybridRetriever] ${fileId}: reusing ${donor.n}/${chunkCount} vectors from identical file ${donor.file_id}`);
            return true;
        } catch (e) {
            console.warn('[ModeHybridRetriever] seedFromIdenticalFile failed; embedding this copy on its own:', e);
            return false;
        }
    }

    /**
     * After an error escaped the batch loop: keep the sub-batches already
     * checkpointed for this content, give every other chunk a lexical row, and
     * mark the file 'failed' WITH its embedded count so the retry resumes.
     * Returns how many embedded chunks were kept (0 = nothing usable; the caller
     * then falls back to the all-lexical write).
     */
    private keepCheckpointOnFailure(fileId: string, contentHash: string, chunks: string[]): number {
        try {
            const state = this.getIndexState(fileId);
            if (!state || !state.embeddingSpace) return 0;
            const kept = this.loadResumablePrefix(fileId, state, contentHash, state.embeddingSpace, chunks).length;
            if (kept === 0) return 0;
            const ins = this.db.prepare(`
                INSERT OR IGNORE INTO mode_reference_chunks (file_id, chunk_index, text, embedding, embedding_space, created_at)
                VALUES (?, ?, ?, NULL, NULL, ?)
            `);
            const txn = this.db.transaction(() => {
                const now = Date.now();
                for (let i = kept; i < chunks.length; i++) ins.run(fileId, i, chunks[i], now);
            });
            txn();
            this.dropPersistedVectors(fileId);
            this.updateIndexState(fileId, contentHash, chunks.length, 'failed', state.embeddingSpace, kept);
            return kept;
        } catch (e) {
            console.warn('[ModeHybridRetriever] keepCheckpointOnFailure failed; falling back to lexical-only:', e);
            return 0;
        }
    }

    /**
     * How many of this file's chunks actually carry a usable vector, read from
     * the ROWS rather than from anything we remembered writing.
     *
     * embedded_chunk_count is a cache of this query. A cache can drift from the
     * thing it caches — that is the entire failure this closes — so the number
     * persisted into the state row is derived here, after the write, instead of
     * being the count the embedding loop believed it had.
     *
     * Filters on the space for the same reason retrieval does: a vector from a
     * different embedding space is not a usable vector, so counting it would
     * report a file as indexed for a space in which it cannot be searched.
     */
    private countPersistedVectors(fileId: string, space: string | null): number {
        if (!space) return 0;
        try {
            const row = this.db.prepare(
                'SELECT COUNT(*) AS n FROM mode_reference_chunks WHERE file_id = ? AND embedding IS NOT NULL AND embedding_space = ?'
            ).get(fileId, space) as { n?: number } | undefined;
            return typeof row?.n === 'number' ? row.n : 0;
        } catch (e) {
            console.warn('[ModeHybridRetriever] countPersistedVectors failed:', e);
            return 0;
        }
    }

    /**
     * Drop every index whose file id starts with `prefix` except `keepId`. Profile
     * documents are indexed under `profile:<kind>:<contentHash>` (they are not mode
     * reference files and have no row to cascade from), so a re-upload would
     * otherwise leave the previous version's chunks and vectors behind for good.
     */
    public pruneFileIndexesByPrefix(prefix: string, keepId: string): number {
        try {
            // BOTH tables: a job interrupted between its two writes leaves chunk
            // rows with no state row (or the reverse), and either is user text.
            const like = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
            const ids = [...new Set((this.db.prepare(
                "SELECT file_id AS id FROM mode_reference_index_state WHERE file_id LIKE ? ESCAPE '\\' "
                + "UNION SELECT file_id AS id FROM mode_reference_chunks WHERE file_id LIKE ? ESCAPE '\\'",
            ).all(like, like) as Array<{ id: string }>).map((r) => r.id))].filter((id) => id !== keepId);
            // One still running may have no row yet: the older version of the same document.
            for (const id of this.inflightIndex.keys()) if (id.startsWith(prefix) && id !== keepId && !ids.includes(id)) ids.push(id);
            for (const id of ids) this.dropFileIndex(id);
            return ids.length;
        } catch (e) {
            console.warn('[ModeHybridRetriever] pruneFileIndexesByPrefix failed:', e);
            return 0;
        }
    }

    /**
     * Index rows of mode files that are gone. Before 2026-12-24 a file deleted
     * while it was being indexed left its text here, where nothing lists it and
     * nothing removed it. Only `ref_` ids: a profile document has no file row.
     */
    public dropIndexesOfMissingFiles(): number {
        try {
            const gone = this.db.prepare(
                "SELECT file_id AS id FROM mode_reference_index_state WHERE file_id LIKE 'ref!_%' ESCAPE '!' AND file_id NOT IN (SELECT id FROM mode_reference_files) "
                + "UNION SELECT file_id AS id FROM mode_reference_chunks WHERE file_id LIKE 'ref!_%' ESCAPE '!' AND file_id NOT IN (SELECT id FROM mode_reference_files)",
            ).all() as Array<{ id: string }>;
            for (const { id } of gone) this.dropFileIndex(id);
            return gone.length;
        } catch (e) {
            console.warn('[ModeHybridRetriever] dropIndexesOfMissingFiles failed:', e);
            return 0;
        }
    }

    /** A deleted file: its chunks and index state go, its running job stops, and nothing indexes it again. */
    public removeFileIndex(fileId: string): void {
        this.removedFiles.add(fileId);
        this.dropFileIndex(fileId);
    }

    private dropFileIndex(fileId: string): void {
        const running = this.inflightIndex.get(fileId);
        if (running) {
            running.run.removed = true;
            this.inflightIndex.delete(fileId);   // the same document uploaded again starts a job of its own
        }
        this.dropPersistedVectors(fileId);
        try {
            this.db.prepare('DELETE FROM mode_reference_chunks WHERE file_id = ?').run(fileId);
        } catch (e) {
            console.warn('[ModeHybridRetriever] removeFileIndex failed:', e);
        }
        this.removeIndexState(fileId);
        this.chunkCache.delete(fileId);
    }

    /**
     * Load persisted chunk vectors for a set of files, keyed by
     * `${fileId}:${chunkIndex}`. Only vectors produced in `space` are returned
     * — a space mismatch is treated as un-indexed (degrade to lexical), never
     * compared cross-space.
     */
    /**
     * Persisted vectors held in memory between questions (autopilot 2026-11-27). Reading every chunk vector back from
     * SQLite and copying it into a JS array on EVERY question made retrieval over a ~500k-token reference file cost
     * ~0.7 s before the model call (dispatch p50 739 ms against 16 ms for a 10k file, 60 questions each). Keyed by file
     * id and stamped with that file's index-state row; every write to either table drops the entry (see
     * dropPersistedVectors), and a stamp mismatch re-reads, so a stale vector is never served. Bounded by
     * PERSISTED_VECTOR_CACHE_MAX vectors, oldest file first. Pure JS memory: same on macOS and Windows.
     */
    private persistedVecCache = new Map<string, { space: string; stamp: string; vecs: Map<number, Float32Array> }>();

    private dropPersistedVectors(fileId?: string): void {
        if (fileId === undefined) this.persistedVecCache.clear();
        else this.persistedVecCache.delete(fileId);
    }

    private persistedVectorStamp(fileId: string): string | null {
        const st = this.getIndexState(fileId);
        return st ? `${st.fileHash}|${st.indexedAt}|${st.chunkCount}|${st.embeddedChunkCount}|${st.status}|${st.embeddingSpace ?? ''}` : null;
    }

    private loadPersistedEmbeddings(fileIds: string[], space: string): Map<string, ArrayLike<number>> {
        const out = new Map<string, ArrayLike<number>>();
        if (fileIds.length === 0) return out;
        try {
            for (const fileId of fileIds) {
                const stamp = this.persistedVectorStamp(fileId);
                let entry = stamp !== null ? this.persistedVecCache.get(fileId) : undefined;
                // Least recently used: a hit moves to the end, so two files that both fit are not evicted in turn.
                if (entry && entry.space === space && entry.stamp === stamp) { this.persistedVecCache.delete(fileId); this.persistedVecCache.set(fileId, entry); }
                if (!entry || entry.space !== space || entry.stamp !== stamp) {
                    const rows = this.db.prepare(`
                        SELECT chunk_index, embedding FROM mode_reference_chunks
                        WHERE file_id = ? AND embedding IS NOT NULL AND embedding_space = ?
                    `).all(fileId, space) as any[];
                    const vecs = new Map<number, Float32Array>();
                    for (const row of rows) {
                        const buf: Buffer = row.embedding;
                        // A copy, not a view: the row's Buffer is not ours to keep.
                        vecs.set(row.chunk_index, new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
                    }
                    entry = { space, stamp: stamp ?? '', vecs };
                    if (stamp !== null) {
                        this.persistedVecCache.delete(fileId);
                        this.persistedVecCache.set(fileId, entry);
                        let total = 0;
                        for (const e of this.persistedVecCache.values()) total += e.vecs.size;
                        for (const [id, e] of this.persistedVecCache) {
                            if (total <= PERSISTED_VECTOR_CACHE_MAX || id === fileId) break;
                            total -= e.vecs.size;
                            this.persistedVecCache.delete(id);
                        }
                    }
                }
                for (const [i, v] of entry.vecs) out.set(`${fileId}:${i}`, v);
            }
        } catch (e) {
            console.warn('[ModeHybridRetriever] loadPersistedEmbeddings failed:', e);
        }
        return out;
    }

    /** What readAhead last went through: the files as they were indexed then. */
    private readAheadOf = '';

    /**
     * Take the files into memory before the first question needs them. That question read every
     * stored vector from the disk and counted the words of every file, all in one go: five files
     * of 200 pages, first question after a start, 1.3 s in which the app stood still (later ones
     * 0.1 s, 2026-12-25). Here it is the same reading in small steps, `pause` between them. A
     * question that comes meanwhile does the rest itself, as before.
     */
    public async readAhead(files: ModeReferenceFile[], pause: () => Promise<void>): Promise<void> {
        const space = this.embeddingPipeline.getActiveSpaceKey?.() ?? null;
        const state = JSON.stringify([space, ...files.map((file) => [file.id, this.persistedVectorStamp(file.id)])]);
        if (state === this.readAheadOf) return;
        this.readAheadOf = state;
        const touch = this.db.prepare('SELECT substr(embedding, -1) FROM mode_reference_chunks WHERE file_id = ? AND chunk_index BETWEEN ? AND ?');
        const words = new Map<string, Array<Set<string>>>();
        let room = PERSISTED_VECTOR_CACHE_MAX;
        for (const file of files) {
            await pause();
            if (this.removedFiles.has(file.id)) continue;
            const pieces = this.getModeFileChunks([file]);
            room -= pieces.length;
            const stored = !!space && room >= 0 && this.getIndexState(file.id)?.status === 'ready'
                && !this.needsReindexing(file) && !this.persistedVecCache.has(file.id);
            const sets: Array<Set<string>> = [];
            for (let from = 0; from < pieces.length; from += 64) {
                await pause();
                if (stored) touch.all(file.id, from, from + 63);
                for (const piece of pieces.slice(from, from + 64)) sets.push(poolWords(piece.text));
            }
            words.set(file.id, sets);
            if (stored && !this.removedFiles.has(file.id)) this.loadPersistedEmbeddings([file.id], space);
        }
        await pause();
        const kept = files.filter((file) => !this.removedFiles.has(file.id));
        this.lexicalStatsFor(this.getModeFileChunks(kept), kept.flatMap((file) => words.get(file.id) ?? []));
    }

    /**
     * Parse mode reference files from JSON-serialized storage in mode_reference_files table
     */
    private getModeFileChunks(files: ModeReferenceFile[]): ChunkCandidate[] {
        const candidates: ChunkCandidate[] = [];
        const metaIds: string[] = [];
        const metaArrays: string[][] = [];

        for (const file of files) {
            if (!file.content.trim()) continue;

            const content = file.content.trim();
            const contentHash = indexHash(content);

            // Reuse cached chunks when the content is unchanged; otherwise re-chunk
            // and refresh the cache (audit finding #8 — was re-chunking every query).
            let chunks: string[];
            const cached = this.chunkCache.get(file.id);
            if (cached && cached.hash === contentHash) {
                chunks = cached.chunks;
            } else {
                chunks = this.chunkText(content);
                this.chunkCache.set(file.id, { hash: contentHash, chunks });
            }
            metaIds.push(file.id);
            metaArrays.push(chunks);

            for (let i = 0; i < chunks.length; i++) {
                candidates.push({
                    sourceId: file.id,
                    fileName: file.fileName || 'unknown',
                    text: chunks[i],
                    chunkIndex: i,
                    ftsScore: 0,  // Computed later per query
                    vectorScore: 0
                });
            }
        }

        this.fullPoolMeta.set(candidates, { ids: metaIds, arrays: metaArrays });
        return candidates;
    }

    /**
     * Section-aware chunker (audit 2026-06-27, mirror of ModeContextRetriever.chunkText).
     * Splits on heading boundaries so a heading + body stay together, with a
     * word-window fallback inside long sections. The old pure word-window
     * chunker could place a heading in one chunk and its body in the next,
     * which defeated section-aware retrieval. [Page N] markers from PDF
     * ingest are SOFT boundaries — they don't close a section.
     */
    private chunkText(content: string): string[] {
        // One normalisation for all three branches — the row splitter and the
        // Document Map split on "\n" exactly as the semantic chunker does, and a
        // CRLF file (any text file authored on Windows) defeated their line
        // patterns the same way. See semanticChunker.normalizeLineEndings.
        content = normalizeLineEndings(content);
        // TABULAR data (CSV/TSV) is chunked by ROWS with the header repeated, so a
        // query for one entity retrieves its row with columns labelled instead of a
        // giant undifferentiated blob (which caused fabricated figures on datasets).
        const table = tabularChunks(content);
        if (table) return table;

        // STRUCTURED documents (real ToC + numbered sections, e.g. a thesis PDF)
        // are chunked by the shared Document Map, which EXCLUDES the Table of
        // Contents and tags each chunk `[Section N.N | pX-Y]`. This is the same
        // chunker the lexical retriever uses — keeping them identical prevents
        // the hybrid path from silently serving ToC fragments (the round-6 bug
        // where the fix reached only the lexical path). Flat-prose files (no
        // ToC) fall through to the legacy heading/word-window chunker below.
        const docMap = buildDocumentMap(content);
        const sectionChunks = sectionAwareChunksFromMap(docMap, CHUNK_WORDS, CHUNK_OVERLAP);
        if (sectionChunks) return sectionChunks;

        // FLAT PROSE (no ToC): boundary-driven chunking with heading-path
        // prefixes (T9, 2026-08-28). This replaces a 140-word window with 30-word
        // overlap that prefixed only the LEAF heading — so a file with five
        // projects x six identically-named sections produced five "Idempotency"
        // chunks that were near-neighbours in embedding space with nothing to
        // tell them apart. Measured: heading paths take top-1-correct-project
        // from 1/5 to 5/5 when paired with entity anchoring, and anchoring alone
        // recovers almost nothing without them.
        //
        // The reporter's 63k combined markdown has no ToC, so THIS is the path
        // his file takes. See semanticChunker.ts for the size guardrails and for
        // why CHUNKER_VERSION must be bumped with any change here.
        return semanticChunks(content);
    }

    /**
     * Compute FTS/BM25-style score for a chunk given query words
     */
    private computeFtsScore(chunk: string, queryWords: Set<string>): number {
        if (queryWords.size === 0) return 0;
        const chunkWords = wordsOf(chunk);
        if (chunkWords.length === 0) return 0;

        let matches = 0;
        const seen = new Set<string>();
        for (const word of chunkWords) {
            if (queryWords.has(word) && !seen.has(word)) {
                matches++;
                seen.add(word);
            }
        }
        return matches / Math.sqrt(queryWords.size * Math.max(1, new Set(chunkWords).size));
    }

    /**
     * Corpus statistics for the pool being ranked, built once per retrieve().
     * Every lexical call site in one retrieve() passes the SAME `allCandidates`
     * array, so array identity is the cache key; a concurrent retrieve over a
     * different pool just rebuilds. Null below IDF_MIN_POOL chunks — the legacy
     * unweighted score is used there (see lexicalTokens.ts).
     */
    private lexicalStatsCache: { pool: ChunkCandidate[]; stats: LexicalStats | null; index: Map<string, number> } | null = null;

    private lexicalStatsFor(pool: ChunkCandidate[], counted?: Array<Set<string>>): { stats: LexicalStats | null; index: Map<string, number> } {
        if (this.lexicalStatsCache?.pool === pool) return this.lexicalStatsCache;
        // ACROSS QUESTIONS (autopilot 2026-11-27): getModeFileChunks() returns a new array every retrieve(), so the
        // identity check above never held from one question to the next and a ~500k-token file rebuilt its idf table
        // (~150 ms) on every question. A FULL pool built from the same per-file chunk arrays (chunkCache, stable while
        // the content is unchanged), in the same order, has the same texts at the same positions: reuse its stats.
        // Optional: a caller that borrows this method with its own `this` (LexicalFloorScaleF23) has no pool meta.
        const meta = this.fullPoolMeta?.get(pool);
        const prev = this.lexicalStatsByChunks;
        if (meta && prev && prev.ids.length === meta.ids.length
            && prev.ids.every((id, i) => id === meta.ids[i] && prev.arrays[i] === meta.arrays[i])) {
            this.lexicalStatsCache = { pool, stats: prev.stats, index: prev.index };
            return this.lexicalStatsCache;
        }
        const stats = buildLexicalStats(pool.map((c) => c.text), counted);
        const index = new Map<string, number>();
        pool.forEach((c, i) => index.set(`${c.sourceId}:${c.chunkIndex}`, i));
        this.lexicalStatsCache = { pool, stats, index };
        if (meta) this.lexicalStatsByChunks = { ids: meta.ids, arrays: meta.arrays, stats, index };
        return this.lexicalStatsCache;
    }

    /** Which per-file chunk arrays a full pool from getModeFileChunks() was built from, in order. */
    private fullPoolMeta = new WeakMap<ChunkCandidate[], { ids: string[]; arrays: string[][] }>();
    private lexicalStatsByChunks: { ids: string[]; arrays: string[][]; stats: LexicalStats | null; index: Map<string, number> } | null = null;

    private idfQueryWords = new WeakMap<Set<string>, Set<string>>();

    /**
     * Corpus arbitration (lexicalTokens.corpusAnchorsQuestion): does some chunk
     * of these files hold the question's distinctive terms together? Lexical
     * and synchronous — no embedding, no model — so the orchestrator can ask it
     * on a turn the classifier sent down the no-retrieval path. A pool too
     * small for document frequencies (under IDF_MIN_POOL chunks — every upload
     * of a few pages) is judged by content-word share instead of returning
     * false, which silently disabled arbitration for small files (2026-09-30).
     */
    public probeAnchors(files: ModeReferenceFile[], question: string): boolean {
        try {
            const probe = this.probePoolFor(files);
            if (!probe) return false;
            return probe.stats ? corpusAnchorsQuestion(question, probe.stats) : smallPoolAnchorsQuestion(question, probe.texts);
        } catch {
            return false; // a probe must never break a turn
        }
    }

    /**
     * The probe's pool and statistics, reused while the files' chunk arrays are
     * unchanged. getModeFileChunks() builds a NEW candidate array per call, so
     * lexicalStatsFor()'s identity cache never hit for the probe, and the probe
     * now runs on every FAST turn with files attached (including live-meeting
     * turns) — a large file would rebuild its idf table on the main process each
     * time. The per-file chunk arrays ARE stable (chunkCache), so they key this.
     */
    private probePoolCache: { chunkArrays: string[][]; texts: string[]; stats: LexicalStats | null } | null = null;

    private probePoolFor(files: ModeReferenceFile[]): { texts: string[]; stats: LexicalStats | null } | null {
        const pool = this.getModeFileChunks(files);
        if (pool.length === 0) return null;
        const chunkArrays = files
            .filter((f) => f.content.trim())
            .map((f) => this.chunkCache.get(f.id)?.chunks)
            .filter((c): c is string[] => Array.isArray(c));
        const cached = this.probePoolCache;
        if (cached && cached.chunkArrays.length === chunkArrays.length
            && cached.chunkArrays.every((c, i) => c === chunkArrays[i])) {
            return cached;
        }
        // The search's own statistics of the same pool, not a second set of them.
        this.probePoolCache = { chunkArrays, texts: pool.map((c) => c.text), stats: this.lexicalStatsFor(pool).stats };
        return this.probePoolCache;
    }

    /**
     * The lexical branches' floors, shared by the embedder-unavailable branch and
     * the hybrid_threw catch (2026-09-30):
     *
     * EMPTY-LEXICAL FLOOR (2026-09-11) — zero chunks over the threshold while the
     * corpus has some → the best-overlapping chunks at a zero threshold. Strictly
     * positive: a query sharing NO token with the corpus keeps its honest zero.
     *
     * THIN-RESULTS TOP-UP, lexical (2026-09-19). With one or two chunks over the
     * threshold the evidence budget went out mostly EMPTY — room for eight
     * chunks, one sent — and a paraphrased question whose answer sat in the
     * third-best chunk read as "not in the file". A weak extra costs a slot.
     */
    private applyLexicalFloors(
        candidates: ChunkCandidate[],
        allCandidates: ChunkCandidate[],
        queryWords: Set<string>,
        mark: (stage: string, details?: Record<string, unknown>) => void,
        stageSuffix: string,
    ): ChunkCandidate[] {
        if (candidates.length === 0 && allCandidates.length > 0) {
            const floored = this.performLexicalRetrieval(allCandidates, queryWords, 0).filter((c) => c.ftsScore > 0);
            mark(`empty_lexical_floor${stageSuffix}`, { candidateCount: floored.length, pool: allCandidates.length });
            return floored;
        }
        if (candidates.length < THIN_RESULTS_TOPUP_BELOW && allCandidates.length > candidates.length) {
            const seen = new Set(candidates.map((c) => `${c.sourceId}#${c.chunkIndex}`));
            const extra = this.performLexicalRetrieval(allCandidates, queryWords, 0)
                .filter((c) => c.ftsScore > 0 && !seen.has(`${c.sourceId}#${c.chunkIndex}`))
                .sort((a, b) => b.ftsScore - a.ftsScore)
                .slice(0, THIN_RESULTS_TOPUP_MAX);
            if (extra.length) {
                const out = candidates.concat(extra);
                mark(`thin_results_topup_lexical${stageSuffix}`, { added: extra.length, candidateCount: out.length, pool: allCandidates.length });
                return out;
            }
        }
        return candidates;
    }

    /** Lexical score (and anchor boost) for every candidate of `pool`, index-aligned. */
    private lexicalScores(pool: ChunkCandidate[], queryWords: Set<string>): Array<{ fts: number; anchor: number }> {
        const { stats } = this.lexicalStatsFor(pool);
        if (!stats) return pool.map((c) => ({ fts: this.computeFtsScore(c.text, queryWords), anchor: 0 }));
        const idfWords = this.idfQueryWords.get(queryWords) ?? queryWords;
        const q = queryWeights(idfWords, stats);
        // Anchors come from CONTENT words (review finding, reproduced): with raw
        // query words, "how"/"did"/"you" were anchors — rarer in a handbook than
        // the project's own name — and the true chunk got 0.034 of a 0.25 boost
        // while two unrelated "interview questions" chunks got 0.099 each.
        const anchors = anchorTerms(new Set([...idfWords].filter((w) => !isProbeFunctionWord(w))), stats);
        return pool.map((_, i) => {
            const cov = anchorCoverage(anchors, stats.sets[i]);
            return { fts: weightedOverlapScore(q, stats.sets[i], stats.norms[i]), anchor: ANCHOR_BOOST * cov * cov };
        });
    }

    /**
     * Compute cosine similarity between query embedding and chunk embedding
     */
    private computeVectorScore(queryEmbedding: ArrayLike<number>, chunkEmbedding: ArrayLike<number>): number {
        if (queryEmbedding.length !== chunkEmbedding.length) return 0;

        let dotProduct = 0;
        let queryNorm = 0;
        let chunkNorm = 0;

        for (let i = 0; i < queryEmbedding.length; i++) {
            dotProduct += queryEmbedding[i] * chunkEmbedding[i];
            queryNorm += queryEmbedding[i] * queryEmbedding[i];
            chunkNorm += chunkEmbedding[i] * chunkEmbedding[i];
        }

        const queryMag = Math.sqrt(queryNorm);
        const chunkMag = Math.sqrt(chunkNorm);

        if (queryMag === 0 || chunkMag === 0) return 0;
        return dotProduct / (queryMag * chunkMag);
    }

    /**
     * Compute combined FTS + vector score
     */
    private combinedScore(fts: number, vector: number, alpha: number): number {
        return alpha * fts + (1 - alpha) * vector;
    }

    /**
     * Check if embedding provider is available
     */
    private isEmbeddingAvailable(): boolean {
        return this.embeddingPipeline.isReady();
    }

    /**
     * Is a HOSTED embedding provider answering right now? False for the bundled
     * local model, for no embedder at all, and while a hosted provider is demoted
     * to the local fallback. Used to scope the low-confidence query rewrite to the
     * users it was measured to help (owner decision, 2026-09-21).
     */
    public usesHostedEmbeddings(): boolean {
        try {
            if (!this.isEmbeddingAvailable()) return false;
            const provider = this.embeddingPipeline.getActiveProviderName?.();
            return typeof provider === 'string' && provider !== '' && provider !== 'local';
        } catch { return false; }
    }

    /**
     * Hotfix 2026-07-09: in keyless installs the active embedding provider can be
     * the local MiniLM ONNX fallback. Running that query embedding on every typed
     * manual chat turn stacks native ONNX arena pressure with STT/intent/LLM
     * streaming. Use the existing lexical fallback for manual turns unless the
     * env escape hatch disables this mitigation.
     */
    private shouldUseLexicalForLocalManualQuery(hasTranscript: boolean, meetingActive?: boolean, surface?: 'live' | 'manual'): boolean {
        if (hasTranscript) return false;
        const provider = this.embeddingPipeline.getActiveProviderName?.();
        if (provider !== 'local') return false;
        // OUTSIDE A MEETING THE PRESSURE THIS GUARDS AGAINST DOES NOT EXIST
        // (2026-09-19, owner's decision): only an EXPLICIT "no meeting" lifts it.
        if (meetingActive === false) return false;
        if (keylessManualRetrievalForcedLexical()) return true;
        // IN A MEETING every turn queries the vectors (owner decision
        // 2026-11-14, F-ACC-06): typed questions since 2026-10-04, heard turns
        // now too, so a heard paraphrase ("how long do we keep raw data?")
        // finds "retention window: 14 days". Accepted cost: with vector
        // scores the confidence gate reads "low" less often, so the bundled
        // rerank (~0.5 s) runs on fewer heard turns, and the local model
        // embeds each heard question. NATIVELY_KEYLESS_LEXICAL_MANUAL_RETRIEVAL=1
        // still forces keyword-only search for every turn.
        void surface;
        return false;
    }

    /**
     * Per-(modeId, reason) emission timestamps for throttling. An embedding-
     * provider outage during a 1-hour meeting can trigger fallback on every
     * transcript-final + every typed input; without throttling that's
     * hundreds of identical events into the JSONL. We emit at most once per
     * THROTTLE_MS per (modeId, reason).
     */
    private static fallbackEmittedAtByKey = new Map<string, number>();
    private static readonly FALLBACK_THROTTLE_MS = 60_000;

    /**
     * Emit a telemetry event when the retriever falls back to lexical-only.
     * Support and product need this signal in production logs — the previous
     * console.warn vanished into Electron stderr where nobody noticed when
     * the embedding provider quietly broke. See FINDING-007.
     *
     * Loaded lazily via require so this file can still be unit-tested via
     * compiled `dist-electron` without dragging the telemetry log path into
     * the test working directory.
     */
    private emitFallbackTelemetry(props: {
        reason: 'embedding_unavailable' | 'hybrid_threw' | 'db_unavailable';
        candidateCount: number;
        queryTokenCount: number;
        modeId?: string;
        errorClass?: string;
    }): void {
        try {
            const now = Date.now();
            const key = `${props.modeId ?? '_'}::${props.reason}`;
            const last = ModeHybridRetriever.fallbackEmittedAtByKey.get(key) ?? 0;
            if (now - last < ModeHybridRetriever.FALLBACK_THROTTLE_MS) return;
            ModeHybridRetriever.fallbackEmittedAtByKey.set(key, now);

            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { telemetryService } = require('../telemetry/TelemetryService');
            telemetryService.track({
                name: 'rag_lexical_fallback',
                modeId: props.modeId,
                properties: {
                    reason: props.reason,
                    candidateCount: props.candidateCount,
                    queryTokenCount: props.queryTokenCount,
                    errorClass: props.errorClass,
                    // Optional test-run marker. Tests set NATIVELY_TELEMETRY_TEST_RUN_ID
                    // to filter events emitted by their specific run, isolating
                    // from any parallel test or stale JSONL line. Production
                    // leaves this unset.
                    testRunId: process.env.NATIVELY_TELEMETRY_TEST_RUN_ID || undefined,
                },
            });
        } catch {
            // Telemetry must never block retrieval. Failures here are
            // intentionally swallowed; the console.warn at the callsite is
            // still the human-facing breadcrumb.
        }
    }

    /**
     * Reset the throttle cache. Test-only hook — production retains the
     * default 60-second debounce.
     */
    public static __resetFallbackThrottleForTests(): void {
        ModeHybridRetriever.fallbackEmittedAtByKey.clear();
    }

    // ── Phase 0: observe-only retrieval-confidence signal ───────────────────

    /**
     * Compute the low-confidence gate from the SCORED + sorted (desc) candidate
     * list. OBSERVE ONLY — never changes which chunks are returned. `sorted` is
     * the post-threshold candidate set (chunks that cleared the adaptive floor),
     * sorted by combined score descending; for a single large doc the two best
     * may be chunks of the same file, which is exactly the "is there a clear
     * winning passage" signal we want (so this runs on the PRE-dedup list).
     */
    private computeConfidence(
        sorted: ChunkCandidate[],
        queryTokenCount: number,
        candidateCount: number,
        usedFallback: boolean
    ): RetrievalConfidence {
        // Include the POSITIVE answerability contribution (2026-07-13), matching
        // rankScore() and the score reported to the resolver. A chunk selected by
        // a strong structural signal — e.g. a Table-of-Contents navigation chunk
        // promoted for a "title of Chapter N" question, which has zero lexical or
        // vector overlap with the query — is genuinely high-confidence. Judging it
        // on bare combined(fts,vector) alone reported `weak_top`, which tripped the
        // low-confidence gate and escalated to the local cross-encoder reranker for
        // a query that did not need it (and, when the reranker model is unavailable
        // in a headless/benchmark environment, that escalation stalls the turn).
        // Adding only the positive answerability term never LOWERS a chunk's
        // confidence, so a genuinely weak retrieval still trips the gate. Generic:
        // no document, entity, or question text is special-cased.
        // THE GATE READS THE PRE-E11 SCORE (2026-10-04). E11 made a named match
        // worth more in the RANKING; read here, the higher top score satisfied
        // this gate on most heard turns and the bundled rerank stopped being
        // awaited (heard pre-dispatch 500 ms → 24 ms on the dev run) — the
        // opposite of the owner's decision of 2026-10-03 to keep it as it is.
        // The two best gate scores are taken over the whole list, because the
        // list is ordered by the new ranking score.
        const scoreOf = (c: ChunkCandidate) =>
            this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT) + Math.max(0, c.answerabilityGateScore ?? c.answerabilityScore ?? 0);
        const gateScores = sorted.map(scoreOf).sort((x, y) => y - x);
        const topScore = gateScores[0] ?? 0;
        const secondScore = gateScores[1] ?? 0;
        const margin = topScore - secondScore;
        const clearedCount = sorted.length;
        const reasons: RetrievalConfidence['reasons'] = [];

        if (clearedCount === 0) {
            reasons.push('no_candidates');
        } else {
            // Weak top: even the best chunk barely cleared the admit floor.
            if (topScore < CONF_TOP_SCORE_FLOOR) reasons.push('weak_top');
            // Flat margin: top-2 nearly tied AND the top isn't strong on its own.
            if (sorted.length > 1 && margin < CONF_MARGIN_MIN && topScore < CONF_CONFIDENT_FLOOR) {
                reasons.push('flat_margin');
            }
            // Thin results: a content-bearing query returned <2 usable chunks.
            if (clearedCount < 2 && queryTokenCount >= CONF_MIN_QUERY_TOKENS) {
                reasons.push('thin_results');
            }
        }
        // Lexical-degraded: vectors were unavailable on a non-trivial query, so
        // ranking confidence is lower regardless of the score shape. High-value
        // escalation case for a LOCAL reranker (needs no embedder) in Phase 1.
        if (usedFallback && queryTokenCount >= CONF_MIN_QUERY_TOKENS) {
            reasons.push('lexical_degraded');
        }

        return {
            topScore,
            secondScore,
            margin,
            clearedCount,
            candidateCount,
            queryTokenCount,
            usedFallback,
            lowConfidence: reasons.length > 0,
            reasons,
        };
    }

    /**
     * Emit the observe-only `rag_confidence` telemetry. Shares the same 60s
     * (modeId, reason) throttle family as the fallback emitter so a sticky
     * low-confidence condition during a long meeting cannot spam the JSONL —
     * keyed by modeId + a coarse `low|high` bucket, not the full reason set.
     * Never throws; telemetry must never block retrieval.
     */
    private emitConfidenceTelemetry(modeId: string | undefined, conf: RetrievalConfidence): void {
        try {
            const now = Date.now();
            const bucket = conf.lowConfidence ? 'low' : 'high';
            const key = `${modeId ?? '_'}::confidence_${bucket}`;
            const last = ModeHybridRetriever.fallbackEmittedAtByKey.get(key) ?? 0;
            if (now - last < ModeHybridRetriever.FALLBACK_THROTTLE_MS) return;
            ModeHybridRetriever.fallbackEmittedAtByKey.set(key, now);

            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { telemetryService } = require('../telemetry/TelemetryService');
            telemetryService.track({
                name: 'rag_confidence',
                modeId,
                properties: {
                    lowConfidence: conf.lowConfidence,
                    reasons: conf.reasons,
                    // Round scores so the JSONL stays compact and queries group.
                    topScore: Math.round(conf.topScore * 1000) / 1000,
                    margin: Math.round(conf.margin * 1000) / 1000,
                    clearedCount: conf.clearedCount,
                    candidateCount: conf.candidateCount,
                    queryTokenCount: conf.queryTokenCount,
                    usedFallback: conf.usedFallback,
                    testRunId: process.env.NATIVELY_TELEMETRY_TEST_RUN_ID || undefined,
                },
            });
        } catch {
            // Never block retrieval.
        }
    }

    /**
     * Static emitter for callers outside this class (e.g.
     * ModeContextRetriever's db-unavailable branch) that still need to
     * share the (modeId, reason) throttle. Always goes through the same
     * 60-second debounce so a sticky outage cannot spam thousands of
     * events from a per-turn caller.
     */
    public static emitFallbackTelemetryStatic(props: {
        reason: 'embedding_unavailable' | 'hybrid_threw' | 'db_unavailable';
        candidateCount?: number;
        queryTokenCount?: number;
        modeId?: string;
        errorClass?: string;
    }): void {
        try {
            const now = Date.now();
            const key = `${props.modeId ?? '_'}::${props.reason}`;
            const last = ModeHybridRetriever.fallbackEmittedAtByKey.get(key) ?? 0;
            if (now - last < ModeHybridRetriever.FALLBACK_THROTTLE_MS) return;
            ModeHybridRetriever.fallbackEmittedAtByKey.set(key, now);

            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { telemetryService } = require('../telemetry/TelemetryService');
            telemetryService.track({
                name: 'rag_lexical_fallback',
                modeId: props.modeId,
                properties: {
                    reason: props.reason,
                    candidateCount: props.candidateCount,
                    queryTokenCount: props.queryTokenCount,
                    errorClass: props.errorClass,
                    testRunId: process.env.NATIVELY_TELEMETRY_TEST_RUN_ID || undefined,
                },
            });
        } catch {
            // Never block retrieval.
        }
    }

    /**
     * Main retrieval entry point - hybrid FTS + vector search
     */
    async retrieve(params: {
        query: string;
        modeId: string;
        files: ModeReferenceFile[];
        tokenBudget?: number;
        topK?: number;
        /**
         * When false (default), the retriever assumes the caller has NOT
         * accumulated transcript context yet (typed query, start of session).
         * In that case the minimum-combined-score floor is scaled down by
         * `min(1, querySize / 5)` to compensate for the mechanically lower
         * theoretical max score on short bare queries. Pass `true` once a
         * meaningful transcript is in the query string so that the full
         * 0.15 floor applies. See FINDING-001 in
         * docs/testing/MODES_PROFILE_INTELLIGENCE_BUGFIX_LOG.md.
         */
        hasTranscript?: boolean;
        /**
         * Phase 1: when true AND the confidence gate trips AND `ragLocalRerank`
         * is on, escalate a low-confidence query to the local cross-encoder
         * reranker. Set ONLY by manual/typed/follow-up callers — live transcript
         * turns leave it false so first-token latency is never gated on a
         * (cold) model load. Default false → today's behavior exactly.
         */
        allowRerank?: boolean;
        /**
         * When true (audit 2026-06-27), the hybrid retriever ALSO emits a
         * compact document-identity block at the top of the formatted context,
         * matching the lexical retriever's behaviour for
         * `forceDocumentGrounded` queries. This is what document-grounded
         * custom modes rely on for broad questions like "what is this about?"
         * that have little lexical overlap with the uploaded file. Without it,
         * the hybrid path silently dropped the identity block and answered
         * from chunks only.
         */
        forceDocumentGrounding?: boolean;
        /**
         * Which deadline this turn is racing, for the rerank budget only.
         * ABSENT means the tighter live budget — a caller that has not declared
         * itself must never be handed the manual budget on a live turn.
         */
        rerankSurface?: RerankSurface;
        /**
         * The CALLER's own deadline for the whole retrieval, when it races
         * retrieval against a timer (the legacy streamChat path: 1000ms, 2000ms
         * doc-grounded). A rerank whose budget cannot fit inside it is not
         * started — see rerankBudgetFitsDeadline for the measured waste.
         */
        rerankDeadlineMs?: number;
        /** Exhaustive request: rerank pool = the user's candidateCount × this,
         *  capped at 2×RERANK_CANDIDATE_POOL. Absent/1 = the setting exactly. */
        rerankPoolMultiplier?: number;
        /**
         * The caller's retrieval budget for the QUERY EMBEDDING's retries, in ms
         * (EmbeddingPipeline.getEmbeddingForQuery → retryBudgetMs). The V3
         * orchestrator plans retrieval at 1200 ms (2400 ms exhaustive) but had
         * no way to hand that number to this hop, so a slow hosted embed route
         * ran its full 3-attempt ladder (13 s measured) inside a live turn.
         * Absent = the historical ladder (legacy/manual callers).
         */
        queryEmbedRetryBudgetMs?: number;
        /** Is a meeting / STT session running? Only an explicit `false` lets the bundled embedder's vectors be queried. */
        meetingActive?: boolean;
        /** Packer cost per item beyond its text, counted against tokenBudget (E11). */
        perItemOverheadTokens?: number;
    }): Promise<ModeRetrievedContext> {
        const {
            query,
            files: rawFiles,
            tokenBudget: _rawTokenBudget,
            topK: _rawTopK,
            hasTranscript = false,
            allowRerank = false,
            forceDocumentGrounding = false,
            rerankSurface,
            rerankDeadlineMs,
            rerankPoolMultiplier,
            queryEmbedRetryBudgetMs,
            perItemOverheadTokens = 0,
        } = params;
        // Unsearchable placeholder files (deep-run 2, issue 12): an image-only
        // PDF's "[Page 1] [Page 2]" extraction is not evidence — served as a
        // candidate it was retrieved, admitted, and answered from generically.
        // OCR_REQUIRED files are excluded from retrieval entirely; the ingest
        // audit already told the user why the file cannot answer anything.
        const files = rawFiles.filter((f) => !isPlaceholderOnlyContent(f.content || ''));
        // Auto-upgrade limits for doc-grounded large PDFs (mirrors the guard in
        // ModeContextRetriever.retrieve()). Must be applied AFTER extracting
        // forceDocumentGrounding from params — JS destructuring can't reference
        // sibling parameters.
        const DOC_GROUNDED_TOKEN_BUDGET_LOCAL = 3600;
        const DOC_GROUNDED_TOP_K_LOCAL = 12;
        const tokenBudget = _rawTokenBudget != null
            ? _rawTokenBudget
            : (forceDocumentGrounding ? DOC_GROUNDED_TOKEN_BUDGET_LOCAL : DEFAULT_TOKEN_BUDGET);
        const topK = _rawTopK != null
            ? _rawTopK
            : (forceDocumentGrounding ? DOC_GROUNDED_TOP_K_LOCAL : DEFAULT_TOP_K);

        // If no files, return empty
        if (files.length === 0) {
            return {
                chunks: [],
                formattedContext: '',
                usedFallback: false,
                usedHybrid: false
            };
        }

        // Keep the raw user question outside this retriever. Document-grounded
        // ranking uses only its derived factual query so a conversational wrapper
        // cannot dilute lexical, semantic, or section-planner relevance.
        const queryText = (forceDocumentGrounding
            ? normalizeDocumentGroundedRetrievalQuery(query)
            : query).trim();
        const queryWords = new Set(wordsOf(queryText));
        // The idf-weighted scorer also sees the query's short numeric tokens
        // ("pod 13", "step 6"). Kept OUT of `queryWords` itself: that set sizes
        // the adaptive threshold and feeds the legacy small-pool scorer, neither
        // of which can discount a numeral. Keyed by the set's identity so every
        // lexical call site in this retrieve() finds it without a signature change.
        this.idfQueryWords.set(queryWords, new Set(wordsOf(queryText, { shortNumerics: true })));

        // Zero-token query short-circuit: if the user input collapses to no
        // searchable tokens after stripping <=2-char words / possessives /
        // contractions, return the fallback shape instead of letting the
        // (adaptive) threshold drop to 0 and admit every chunk.
        if (queryWords.size === 0) {
            return {
                chunks: [],
                formattedContext: '',
                usedFallback: true,
                usedHybrid: false
            };
        }

        // Get chunks from all files
        const allCandidates = this.getModeFileChunks(files);
        if (retrievalDiagnosticsEnabled()) {
            try {
                const embReady = this.isEmbeddingAvailable();
                const activeSpace = (this.embeddingPipeline as any).getActiveSpaceKey?.() ?? null;
                const perFile = files.map(f => {
                    const chs = allCandidates.filter(c => c.sourceId === f.id);
                    const tagged = chs.filter(c => /^\[Section\s+[\d.]+\s*\|/.test(c.text)).length;
                    return { id: f.id.slice(0, 12), name: f.fileName, chunks: chs.length, sectionTagged: tagged };
                });
                diagLog('HYBRID retrieve() entry', { query: queryText, forceDocumentGrounding, embReady, activeSpace, topK, files: perFile });
            } catch (e) { diagLog('HYBRID entry trace err', (e as any)?.message); }
        }

        if (allCandidates.length === 0) {
            return {
                chunks: [],
                formattedContext: '',
                usedFallback: false,
                usedHybrid: false
            };
        }

        // Adaptive threshold — see comment on `hasTranscript` parameter above.
        const adaptiveThreshold = hasTranscript
            ? MIN_COMBINED_SCORE
            : MIN_COMBINED_SCORE * Math.min(1, queryWords.size / 5);
        const queryShape = classifyDocumentQuestionShape(queryText);
        const broadQuery = isBroadDocumentQuery(queryText);

        let candidates: ChunkCandidate[] = [];

        const usingLexicalForLocalManualQuery = this.shouldUseLexicalForLocalManualQuery(hasTranscript, params.meetingActive, rerankSurface);
        let degradedReason: RetrievalDegradedReason | undefined;

        const h4StageTrace = process.env.NATIVELY_E2E === '1'
            && process.env.NATIVELY_H4_STAGE_TRACE === '1';
        const h4StartedAt = Date.now();
        const markH4HybridStage = (stage: string, details: Record<string, unknown> = {}) => {
            if (h4StageTrace) console.log('[TRACE:H4-HYBRID]', JSON.stringify({ stage, atMs: Date.now() - h4StartedAt, ...details }));
        };
        // Try hybrid retrieval first, fall back to lexical-only. Keyless/manual
        // local-ONNX query embedding is intentionally treated like an unavailable
        // embedding provider to reduce crash-prone native memory pressure.
        markH4HybridStage('ranking_enter', { embeddingAvailable: this.isEmbeddingAvailable(), usingLexicalForLocalManualQuery });
        if (this.isEmbeddingAvailable() && !usingLexicalForLocalManualQuery) {
            try {
                markH4HybridStage('perform_hybrid_enter', { candidateCount: allCandidates.length });
                const vectorStats = { scored: 0, withVector: 0 };
                candidates = await this.performHybridRetrieval(allCandidates, queryWords, queryText, adaptiveThreshold, files, queryEmbedRetryBudgetMs, vectorStats);
                markH4HybridStage('perform_hybrid_exit', { candidateCount: candidates.length });
                // NO CHUNK HAD A VECTOR (F-ACC-06, 2026-11-13). An embedder is up
                // but none of this corpus is indexed in the active space yet, and
                // more chunks are missing than the hot path may embed
                // (QUERY_EPHEMERAL_EMBED_MAX): every chunk scored lexically while
                // the turn reported itself as hybrid. Same chunks, same order —
                // only the report and this log line change.
                if (vectorStats.scored > 0 && vectorStats.withVector === 0) {
                    degradedReason = 'no_chunk_vectors';
                    console.warn(`[ModeHybridRetriever] no chunk of ${vectorStats.scored} has a vector in the active space yet; this turn is lexical-only (cosine contributed nothing), vectors are being built in the background`);
                }
                // EMPTY-HYBRID FLOOR (2026-09-07, always answer). A paraphrased live
                // question ("did we get paged or did a customer tell us") against a
                // two-chunk mode scored every chunk under MIN_COMBINED_SCORE and the
                // turn went to the model with NO evidence — while the answer sat in
                // the only chunk that mentioned "pager". When the corpus has
                // candidates and the threshold kept none, lexical retrieval at a zero
                // threshold returns the best-overlapping chunks; downstream selection
                // still caps them and the composer still judges answerability.
                if (candidates.length === 0 && allCandidates.length > 0) {
                    candidates = this.performLexicalRetrieval(allCandidates, queryWords, 0);
                    markH4HybridStage('empty_hybrid_floor', { candidateCount: candidates.length, pool: allCandidates.length });
                } else if (candidates.length < THIN_RESULTS_TOPUP_BELOW && allCandidates.length > candidates.length) {
                    // THIN-RESULTS TOP-UP (2026-09-11). A one-content-word lookup
                    // ("what does the document say the tooling is") cleared the
                    // combined threshold with ONE chunk — the handbook's title —
                    // while the on-call section holding "Tooling: PagerDuty…"
                    // scored under it on both arms, and the turn went out as
                    // "the exact tools weren't retrieved". When the hybrid arm
                    // returns fewer than a handful, chunks that share a token
                    // with the question join the pool; the reranker orders them
                    // and selection still caps them, so a weak extra costs a
                    // rerank slot, never an answer.
                    const seen = new Set(candidates.map((c) => `${c.sourceId}#${c.chunkIndex}`));
                    const extra = this.performLexicalRetrieval(allCandidates, queryWords, 0)
                        .filter((c) => c.ftsScore > 0 && !seen.has(`${c.sourceId}#${c.chunkIndex}`))
                        .sort((a, b) => b.ftsScore - a.ftsScore)
                        .slice(0, THIN_RESULTS_TOPUP_MAX);
                    if (extra.length) {
                        candidates = candidates.concat(extra);
                        markH4HybridStage('thin_results_topup', { added: extra.length, candidateCount: candidates.length, pool: allCandidates.length });
                    }
                }
            } catch (error) {
                markH4HybridStage('perform_hybrid_error', { message: error instanceof Error ? error.message : String(error) });
                console.warn('[ModeHybridRetriever] Hybrid retrieval failed, falling back to lexical:', error);
                this.emitFallbackTelemetry({
                    reason: 'hybrid_threw',
                    candidateCount: allCandidates.length,
                    queryTokenCount: queryWords.size,
                    modeId: params.modeId,
                    errorClass: error instanceof Error ? error.constructor.name : typeof error,
                });
                degradedReason = 'hybrid_threw';
                candidates = this.performLexicalRetrieval(allCandidates, queryWords, toLexicalThreshold(adaptiveThreshold));
                // Same floors as the embedder-unavailable branch (2026-09-30): this
                // catch is where a query embed that hard-failed MID-TURN lands, and
                // it handed the model nothing whenever the lexical threshold kept
                // no chunk — the one branch of the three without a floor.
                candidates = this.applyLexicalFloors(candidates, allCandidates, queryWords, markH4HybridStage, '_after_throw');
            }
        } else {
            degradedReason = usingLexicalForLocalManualQuery ? 'local_lexical' : 'embedding_unavailable';
            if (usingLexicalForLocalManualQuery) {
                // Only with NATIVELY_KEYLESS_LEXICAL_MANUAL_RETRIEVAL=1 since 2026-11-14.
                console.warn('[ModeHybridRetriever] Local ONNX provider in a meeting with NATIVELY_KEYLESS_LEXICAL_MANUAL_RETRIEVAL=1: this turn is lexical-only (no query embed, cosine not used)');
            } else {
                console.warn('[ModeHybridRetriever] Embedding provider unavailable, using lexical fallback (no embeddings: this turn is lexical-only, not hybrid)');
            }
            this.emitFallbackTelemetry({
                reason: 'embedding_unavailable',
                candidateCount: allCandidates.length,
                queryTokenCount: queryWords.size,
                modeId: params.modeId,
            });
            candidates = this.performLexicalRetrieval(allCandidates, queryWords, toLexicalThreshold(adaptiveThreshold));
            // EMPTY-LEXICAL FLOOR (2026-09-11). The hybrid branch above already
            // refuses to hand the model NOTHING while the corpus has chunks; this
            // branch did not, and it is the branch a network outage lands in.
            // Measured with the pinned provider demoted at launch: "what was
            // jonas talking about again" scored one overlapping token against
            // an incident timeline whose row named Jonas, fell under the
            // threshold, and the turn went out with zero evidence — "the meeting
            // notes weren't retrieved for this turn". Same floor, same reasoning:
            // the best-overlapping chunks at a zero threshold, still capped and
            // still judged for answerability downstream.
            // Strictly positive: a query sharing NO token with the corpus keeps
            // its honest zero (the confidence signal reports no_candidates).
            candidates = this.applyLexicalFloors(candidates, allCandidates, queryWords, markH4HybridStage, '');
        }

        markH4HybridStage('ranking_complete', { candidateCount: candidates.length });
        if (forceDocumentGrounding) {
            // Preserve the Document Map's structural routing in the hybrid path.
            // The lexical retriever already uses this advisory section signal; omitting
            // it here meant the canonical Context OS resolver could retrieve a
            // topically similar section while excluding the exact table/subsection.
            markH4HybridStage('document_map_enter', { fileCount: files.length });
            const sectionTargets = files.flatMap((file) => {
                const map = buildDocumentMap(file.content);
                return map.hasToc ? resolveTargetSections(queryText, map) : [];
            });
            const uniqueSectionTargets = [...new Set(sectionTargets)];
            markH4HybridStage('document_map_exit', {
                targetCount: uniqueSectionTargets.length,
                targets: uniqueSectionTargets,
            });

            // Targeted-section restore (2026-07-13): resolveTargetSections is a
            // strong, precise routing signal — it maps "what working voltage is
            // listed for Mercury X1?" to §2.3.2 (Technical Specifications). But a
            // TABLE section has low natural-language embedding similarity to the
            // question, so its chunk can fall below the admission floor and be
            // dropped BEFORE the section-target boost in applyAnswerabilityScores
            // can act on it (the boost cannot rescue a non-admitted chunk). Restore
            // any targeted section's chunks from the full pool so the boost applies.
            // Mirrors the navigation restore below; generic (no document/entity text).
            if (uniqueSectionTargets.length > 0) {
                const admitted = new Set(candidates.map((c) => `${c.sourceId}:${c.chunkIndex}`));
                const matchesTarget = (text: string): boolean => {
                    const section = text.match(/^\[Section\s+([\d.]+)\s*\|/)?.[1];
                    if (!section) return false;
                    return uniqueSectionTargets.some((t) => section === t || section.startsWith(`${t}.`));
                };
                for (const candidate of allCandidates) {
                    if (!matchesTarget(candidate.text)) continue;
                    const key = `${candidate.sourceId}:${candidate.chunkIndex}`;
                    if (admitted.has(key)) continue;
                    candidates.push({ ...candidate });
                    admitted.add(key);
                }
            }

            markH4HybridStage('answerability_enter', { candidateCount: candidates.length });
            candidates = this.applyAnswerabilityScores(candidates, queryText, queryShape, uniqueSectionTargets);
            markH4HybridStage('answerability_exit', { candidateCount: candidates.length });

            // Positional restore (deep-test D4, 2026-08-01): "What is the
            // last-page canary?" names a POSITION, not content. When the target
            // line is a bare identifier the answer chunk shares no vocabulary
            // with the question (measured: all 14 chunks of the system-design
            // PDF tied on the stopword "the"), so ranking is noise and the tail
            // chunk loses. A first/last locator in the query is a deterministic
            // navigation signal — restore and boost the corresponding chunk per
            // file, exactly as the section-target and ToC restores above do for
            // their signals. Generic: no content or identifier text referenced.
            {
                const wantsTail = /\b(last|final|end(?:ing)?|closing)[-\s]?(page|pages|section|chunk|part|paragraph|appendix)\b|\bend of (the )?(document|file|pdf|doc)\b/i.test(queryText);
                const wantsHead = /\b(first|opening|beginning|start(?:ing)?)[-\s]?(page|pages|section|chunk|part|paragraph)\b|\b(start|beginning) of (the )?(document|file|pdf|doc)\b/i.test(queryText);
                if (wantsTail || wantsHead) {
                    const range = new Map<string, { min: number; max: number }>();
                    for (const c of allCandidates) {
                        const idx = c.chunkIndex ?? 0;
                        const cur = range.get(c.sourceId) ?? { min: Infinity, max: -Infinity };
                        if (idx < cur.min) cur.min = idx;
                        if (idx > cur.max) cur.max = idx;
                        range.set(c.sourceId, cur);
                    }
                    const isPositional = (c: { sourceId: string; chunkIndex?: number }): boolean => {
                        const r = range.get(c.sourceId);
                        if (!r) return false;
                        const idx = c.chunkIndex ?? 0;
                        return (wantsTail && idx === r.max) || (wantsHead && idx === r.min);
                    };
                    const admitted = new Set(candidates.map((c) => `${c.sourceId}:${c.chunkIndex}`));
                    for (const c of allCandidates) {
                        if (!isPositional(c)) continue;
                        const key = `${c.sourceId}:${c.chunkIndex}`;
                        if (!admitted.has(key)) {
                            candidates.push({ ...c });
                            admitted.add(key);
                        }
                    }
                    candidates = candidates.map((c) => (isPositional(c)
                        ? {
                            ...c,
                            answerabilityScore: (c.answerabilityScore ?? 0) + 0.6,
                            answerabilityGateScore: (c.answerabilityGateScore ?? c.answerabilityScore ?? 0) + 0.6,
                            answerabilityBoosts: [...(c.answerabilityBoosts ?? []), 'positional_locator_match'],
                        }
                        : c));
                }
            }

            // A Table of Contents is navigation evidence, not topical evidence.
            // It is excluded from routine section ranking above, then explicitly
            // promoted only when the question directly identifies an entry or a
            // chapter number. This gives chapter-title and printed-page questions
            // their source while preserving the ToC-fragment protections for all
            // ordinary document questions.
            //
            // GATE (2026-07-13): only a genuine STRUCTURAL/navigation question may
            // promote the ToC chunk. `selectTableOfContentsEntries` matches on a
            // shared title word, so a topical question that merely names a section
            // ("What working voltage is listed for Mercury X1?" — "Mercury X1" is a
            // ToC entry title) would otherwise pull the navigation chunk to the top
            // (+1.2) and starve the real spec section that actually holds the value.
            // classifyDocumentQuestionShape cleanly separates the two: title/page/
            // chapter-count questions are 'document_structure_answer'; a spec-value
            // question is 'lecture_answer'. Generic — no document/entity/title text
            // is referenced.
            const isStructuralQuery = queryShape === 'document_structure_answer';
            const navigationEntriesByFile = new Map<string, Set<string>>();
            if (isStructuralQuery) {
                for (const file of files) {
                    const entries = selectTableOfContentsEntries(queryText, buildDocumentMap(file.content));
                    if (entries.length > 0) navigationEntriesByFile.set(file.id, new Set(entries));
                }
            }
            if (navigationEntriesByFile.size > 0) {
                // The lexical/vector admission floor runs before answerability
                // scoring. A question such as "What is the title of Chapter 3?"
                // may have no literal overlap with its `3 Research Methodology`
                // entry, so restore that directly-matched navigation candidate
                // from the complete pool before applying the routing boost.
                const admitted = new Set(candidates.map((candidate) => `${candidate.sourceId}:${candidate.chunkIndex}`));
                for (const candidate of allCandidates) {
                    if (!candidate.text.startsWith('[Table of Contents |')) continue;
                    const entries = navigationEntriesByFile.get(candidate.sourceId);
                    if (!entries || ![...entries].some((entry) => candidate.text.includes(entry))) continue;
                    const key = `${candidate.sourceId}:${candidate.chunkIndex}`;
                    if (!admitted.has(key)) {
                        candidates.push({ ...candidate, ftsScore: 0, vectorScore: 0 });
                        admitted.add(key);
                    }
                }
                candidates = candidates.map((candidate) => {
                    if (!candidate.text.startsWith('[Table of Contents |')) return candidate;
                    const entries = navigationEntriesByFile.get(candidate.sourceId);
                    if (!entries || ![...entries].some((entry) => candidate.text.includes(entry))) return candidate;
                    return {
                        ...candidate,
                        answerabilityScore: (candidate.answerabilityScore ?? 0) + 1.2,
                        answerabilityGateScore: (candidate.answerabilityGateScore ?? candidate.answerabilityScore ?? 0) + 1.2,
                        answerabilityBoosts: [...(candidate.answerabilityBoosts ?? []), 'table_of_contents_navigation_match'],
                    };
                });
            }
        }

        // Sort by combined score descending, layered with answerability for
        // document-grounded questions. FTS/vector remain the base signal; the
        // answerability term only breaks the abstract/overview dominance by
        // preferring chunks that can actually answer this question shape.
        candidates.sort((a, b) => this.rankScore(b, false) - this.rankScore(a, false));

        const usedFallback = !this.isEmbeddingAvailable() || usingLexicalForLocalManualQuery;

        // Phase 0 (observe only): compute the low-confidence signal from the
        // SCORED + sorted, PRE-dedup candidate list. Gated entirely behind the
        // ragConfidenceGate flag — when off this is skipped and the result is
        // byte-for-byte the legacy shape (no `confidence` field).
        const confidence = this.maybeComputeConfidence(
            candidates,
            queryWords.size,
            allCandidates.length,
            usedFallback,
            params.modeId
        );

        // Phase 1: low-confidence MANUAL/follow-up escalation. When the caller
        // permits rerank, the gate trips low-confidence, and the local model is
        // available, re-order the (pre-dedup) candidate pool with the
        // cross-encoder so an answer-bearing chunk that cosine ranked low can
        // still surface. Never changes the result when the gate is
        // high-confidence or the model is unavailable.
        //
        // The trip signal reuses computeConfidence(). The `ragConfidenceGate`
        // telemetry flag and the `ragLocalRerank` escalation flag are
        // INDEPENDENT: rerank computes its own gate locally here, so enabling
        // only `ragLocalRerank` works without also turning on telemetry.
        let reranked = false;
        if (allowRerank) {
            const gate = confidence
                ?? this.computeConfidence(candidates, queryWords.size, allCandidates.length, usedFallback);
            const lowConfidence = gate.lowConfidence === true;

            // A reranker the user CHOSE runs on every permitted query; the
            // bundled default stays a low-confidence escalation.
            //
            // The gate alone was far too narrow for a configured reranker.
            // MEASURED against the running app over 36 doc-grounded retrievals
            // across 9 queries, several written to be deliberately vague: it
            // tripped ONCE. Downloading a 400MB model, selecting it, and
            // watching its Test Connection pass bought re-ordering on 1 query
            // in 36 — with nothing anywhere reporting that it had not run.
            //
            // The bundled model keeps the old behaviour on purpose: a user who
            // never opened the panel should not start paying rerank latency
            // because this changed.
            const explicitlySelected = this.rerankerOverride
                ? false
                : (() => {
                    try {
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { isRerankerExplicitlySelected } = require('../reranking/rerankerConfig') as typeof import('../reranking/rerankerConfig');
                        return isRerankerExplicitlySelected();
                    } catch { return false; }
                })();
            // A reranker the user CHOSE runs on every permitted query. The
            // bundled default runs only when retrieval is unsure.
            //
            // That split has been through three states, and the middle one is
            // why the comment is this long. It began as `if (lowConfidence)`
            // alone, so a chosen reranker ran on 1 query in 36. The escalation
            // was then kept for the bundled model only — until the bundled
            // model was measured and turned out to be the WORST reranker in the
            // benchmark (bge-reranker-base: MRR 0.7558 against a 0.8368
            // no-reranker baseline), at which point the escalation had no
            // beneficiary and was removed entirely.
            //
            // The bundled model is now ms-marco-MiniLM-L-6-v2, which is +0.0320
            // against that baseline at 211ms and 24MB. The escalation has a
            // beneficiary again, so it is back — and it is still an escalation
            // rather than unconditional, because +0.0320 is a real but modest
            // gain and a default install should not pay for it on every query.
            // docs/reranker-benchmark-2026-09-04.md
            const shouldRerank = explicitlySelected || lowConfidence || Boolean(this.rerankerOverride);
            // lowConfidence is still traced: it is no longer a trigger, but it
            // is the signal anyone re-litigating this decision will want.
            markH4HybridStage('rerank_gate', {
                lowConfidence, explicitlySelected, shouldRerank,
                candidateCount: candidates.length, hasOverride: Boolean(this.rerankerOverride),
            });
            // The budget follows the CHOICE, not just the surface (rerankBudget.ts).
            // Resolved BEFORE the gate below so a caller's deadline can be
            // compared against it.
            const RERANK_BUDGET_MS = resolveRerankBudgetMs({ explicitlySelected, surface: rerankSurface });
            if (shouldRerank && !rerankBudgetFitsDeadline({ budgetMs: RERANK_BUDGET_MS, deadlineMs: rerankDeadlineMs })) {
                // The caller will have stopped waiting before this rerank's own
                // budget elapses. Starting it anyway bills a hosted reranker for
                // a result nobody reads (measured: the recap hotkey, 2026-09-07).
                markH4HybridStage('rerank_skipped_deadline', { budgetMs: RERANK_BUDGET_MS, deadlineMs: rerankDeadlineMs, candidateCount: candidates.length });
            } else if (shouldRerank) {
                // A manual-chat answer has a fixed first-useful deadline. The local
                // cross-encoder is optional ranking refinement, so it must never
                // consume that whole deadline and prevent a lexical/evidence-pack
                // answer from reaching the provider. Keep its late result isolated
                // rather than awaiting it on the critical path.
                // The budget follows the CHOICE, not just the surface: a reranker
                // the user selected gets time to finish, while the bundled
                // default keeps the 1200ms that protects a first-useful token.
                // See rerankBudget.ts for the measured case this fixes.
                markH4HybridStage('rerank_enter', { candidateCount: candidates.length, budgetMs: RERANK_BUDGET_MS });
                let waitedFor = true;
                const rerankPromise = this.maybeRerankCandidates(queryText, candidates, rerankPoolMultiplier, () => waitedFor);
                let rerankTimer: NodeJS.Timeout | undefined;
                const raced = await Promise.race([
                    rerankPromise.then((value) => ({ value, timedOut: false })),
                    new Promise<{ value: ChunkCandidate[] | null; timedOut: boolean }>((resolve) => {
                        rerankTimer = setTimeout(() => resolve({ value: null, timedOut: true }), RERANK_BUDGET_MS);
                    }),
                ]);
                if (rerankTimer) clearTimeout(rerankTimer);
                waitedFor = false;
                if (raced.timedOut) {
                    markH4HybridStage('rerank_timeout', { budgetMs: RERANK_BUDGET_MS });
                    rerankPromise.catch(() => { /* late optional rerank never rejects the turn */ });
                } else {
                    markH4HybridStage('rerank_exit', { reranked: Boolean(raced.value), candidateCount: raced.value?.length ?? candidates.length });
                    if (raced.value) {
                        candidates = raced.value;
                        reranked = true;
                    }
                }
            }
        }

        // Deduplicate: keep highest-scoring chunk per file (default), or per
        // section when document-grounded (preserves multi-section answers).
        const deduped = this.deduplicateChunks(candidates, reranked, forceDocumentGrounding);
        markH4HybridStage('dedupe_complete', { candidateCount: deduped.length });

        // Enforce token budget. For document-grounded modes with MULTIPLE files,
        // guarantee each file contributes its best chunk so a large dataset can't
        // starve a small one out of the retrieved set.
        const guaranteePerFile = forceDocumentGrounding && files.length > 1;
        const selected = this.enforceTokenBudget(deduped, tokenBudget, reranked, topK, guaranteePerFile, forceDocumentGrounding, perItemOverheadTokens);
        markH4HybridStage('selection_complete', { chunkCount: selected.length });

        // Format output with citations
        const formattedContext = this.formatContext(selected);

        // Document-grounded custom mode (audit 2026-06-27): prepend a compact
        // identity block so broad questions like "what is this about?" still
        // find the document even when chunks are sparse. We extract the high-
        // signal terms from each file's content directly here — ModeContext-
        // Retriever's buildDocumentIdentity is not exported, and the block is
        // identical for our purposes (mode name + per-file high-signal terms
        // + 500-char opening excerpt).
        if (forceDocumentGrounding && files.length > 0) {
            if (retrievalDiagnosticsEnabled()) {
                diagLog('HYBRID doc-grounded selected', {
                    usedFallback, usedHybrid: !usedFallback, selectedCount: selected.length,
                    selected: selected.map(c => ({
                        sec: (c.text.match(/^\[Section\s+([\d.]+)/) || [])[1] ?? 'UNTAGGED',
                        fts: Number(c.ftsScore.toFixed(3)), vec: Number(c.vectorScore.toFixed(3)),
                        combined: Number(this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT).toFixed(3)),
                        answerability: Number((c.answerabilityScore ?? 0).toFixed(3)),
                        final: Number(this.rankScore(c, reranked).toFixed(3)),
                        boosts: c.answerabilityBoosts ?? [],
                        penalties: c.answerabilityPenalties ?? [],
                        file: c.sourceId.slice(0, 12), first80: c.text.replace(/\s+/g, ' ').slice(0, 80),
                    })),
                });
            }
            const withIdentity = broadQuery;
            let finalContext = withIdentity ? this.prependIdentityBlock(formattedContext, files) : formattedContext;
            // T12: UNCONDITIONAL, unlike the identity block above. The question
            // that most needs it ("what projects have you worked on?") is not
            // reliably `broadQuery`, and a specific question about project A is
            // exactly when the model most needs to know that B..E also exist
            // before it answers "that's the only one".
            const projectIndex = this.buildProjectIndex(selected);
            if (projectIndex) {
                finalContext = finalContext.replace(
                    '<active_mode_retrieved_context>',
                    `<active_mode_retrieved_context>\n${projectIndex}`,
                );
            }
            if (retrievalDiagnosticsEnabled()) {
                const coverage = computeEvidenceCoverage({ question: queryText, retrievedBlock: finalContext, queryShape });
                diagLog('DOC-RANK coverage', coverage);
                diagLog('DOC-RANK identity', { queryShape, broadQuery, identityIncluded: withIdentity, reason: withIdentity ? 'broad_overview_query' : 'specific_query_suppressed' });
            }
            return {
                chunks: selected.map(c => ({
                    sourceId: c.sourceId,
                    fileName: c.fileName,
                    text: c.text,
                    chunkIndex: c.chunkIndex,
                    score: this.reportedDocGroundedScore(c),
                    ftsScore: c.ftsScore,
                    vectorScore: c.vectorScore,
                    ...(typeof c.rerankScore === 'number' ? { rerankScore: c.rerankScore } : {}),
                ...(typeof c.anchorScore === 'number' ? { anchorScore: c.anchorScore } : {}),
                    ...(typeof c.answerabilityScore === 'number' ? { answerabilityScore: c.answerabilityScore } : {}),
                    trustLevel: 'untrusted_reference',
                })),
                formattedContext: finalContext,
                usedFallback,
                // A degraded turn is lexical whatever the provider is (F-ACC-06).
                usedHybrid: !usedFallback && !degradedReason,
                ...(degradedReason ? { degradedReason } : {}),
                ...(confidence ? { confidence } : {})
            };
        }

        return {
            chunks: selected.map(c => ({
                sourceId: c.sourceId,
                fileName: c.fileName,
                text: c.text,
                chunkIndex: c.chunkIndex,
                score: this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT),
                ftsScore: c.ftsScore,
                vectorScore: c.vectorScore,
                ...(typeof c.rerankScore === 'number' ? { rerankScore: c.rerankScore } : {}),
                ...(typeof c.anchorScore === 'number' ? { anchorScore: c.anchorScore } : {}),
                ...(typeof c.answerabilityScore === 'number' ? { answerabilityScore: c.answerabilityScore } : {}),
                trustLevel: 'untrusted_reference'
            })),
            formattedContext,
            usedFallback,
            // Was `isEmbeddingAvailable()`: a heard local-embedder turn, a query
            // embed that threw, or a corpus with no vectors yet all reported
            // "hybrid" while scoring lexically (F-ACC-06, 2026-11-13).
            usedHybrid: !usedFallback && !degradedReason,
            ...(degradedReason ? { degradedReason } : {}),
            ...(confidence ? { confidence } : {})
        };
    }

    /**
     * Phase 1 helper: rerank a low-confidence candidate pool with the local
     * cross-encoder, ONLY when the `ragLocalRerank` flag is on. Returns a NEW
     * candidate array re-ordered by the cross-encoder's relevance, with each
     * chunk's `rerankScore` stamped so the downstream dedup/budget order by it.
     * Returns null (caller keeps the original order) when the flag is off, the
     * model is unavailable, or rerank fails — rerank must never make retrieval
     * worse than the cosine baseline.
     *
     * The pool is capped to RERANK_CANDIDATE_POOL by the existing combined-score
     * order first (so the cross-encoder sees the most plausible chunks within
     * its latency budget), then re-ordered.
     */
    private async maybeRerankCandidates(
        queryText: string,
        sorted: ChunkCandidate[],
        poolMultiplier: number = 1,
        /** False once the caller has gone on without the ranking: the batches left would be work for nobody. */
        stillWaitedFor: () => boolean = () => true,
    ): Promise<ChunkCandidate[] | null> {
        let enabled = false;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { isRagLocalRerankEnabled } = require('../../intelligence/intelligenceFlags');
            enabled = isRagLocalRerankEnabled();
        } catch {
            return null;
        }
        if (!enabled) return null;
        if (sorted.length < 2) return null; // nothing to re-order

        try {
            let reranker = this.rerankerOverride;
            let usingBuiltInLocalReranker = false;

            // An enabled reranker EXTENSION takes over this seam — it never runs
            // BESIDE the built-in. That keeps one rerank stage, one budget and
            // one fallback, and it is what ModeSpeculativeRerank.test.mjs's
            // source guards require ("no new unbounded await"). Resolution is
            // synchronous; with no extension owning the seam it returns null and
            // everything below behaves exactly as before.
            const extensionPort = this.rerankerOverride ? null : (() => {
                try {
                    // eslint-disable-next-line @typescript-eslint/no-var-requires
                    return require('../reranking/RerankerRegistry').getRerankerRegistry().resolvePort();
                } catch { return null; }
            })();
            if (!reranker && extensionPort) {
                reranker = extensionPort;
            }

            // Only run telemetry when the production singleton is in use —
            // the test override lacks isAvailable/isCached, and so does the
            // extension port.
            const productionReranker = (this.rerankerOverride || extensionPort) ? null : (() => {
                try {
                    // eslint-disable-next-line @typescript-eslint/no-var-requires
                    return require('../../rag/LocalReranker').getLocalReranker();
                } catch { return null; }
            })();
            if (!reranker && productionReranker) {
                reranker = productionReranker;
                usingBuiltInLocalReranker = true;
            }

            // Telemetry: if the reranker was requested (enabled gate) but
            // isUnavailable() returns false, surface the reason so silent
            // null-returns become observable in the field. Throttled to
            // once per minute per process — the retriever fires on every
            // doc-grounded Q and we don't want telemetry to dominate.
            if (productionReranker && enabled && !(await productionReranker.isAvailable())) {
                const lastReport = (this as any).__lastRerankUnavailReport ?? 0;
                const now = Date.now();
                if (now - lastReport > 60_000) {
                    (this as any).__lastRerankUnavailReport = now;
                    let reason = 'unknown';
                    try {
                        if (!(await productionReranker.isCached?.())) reason = 'not_cached';
                        else reason = 'load_failed';
                    } catch { /* leave unknown */ }
                    try {
                        // eslint-disable-next-line @typescript-eslint/no-var-requires
                        const { telemetryService } = require('../telemetry/TelemetryService');
                        telemetryService.track({
                            name: 'rag_rerank_unavailable',
                            properties: { reason, modeId: 'unknown', chunkCount: sorted.length },
                        });
                    } catch { /* telemetry never blocks */ }
                }
            }

            // How many candidates the user chose to rerank. Until now this
            // setting was written by Settings > Reranker and read by nothing,
            // so the control looked live and did nothing.
            // An exhaustive request (RetrievalPlan.exhaustive) widens the pool so
            // the reranker can SEE the occurrences it is asked to surface; the
            // 2× ceiling keeps the ONNX arena reasoning above intact.
            const mult = Number.isFinite(poolMultiplier) && poolMultiplier > 1 ? Math.floor(poolMultiplier) : 1;
            const poolSize = Math.min(2 * RERANK_CANDIDATE_POOL, resolveRerankPoolSize() * mult);
            // Per-file floor before the global fill — see rerankPool.ts for the
            // measured case (a padding file monopolised the whole pool).
            const pool = buildRerankPool(sorted, poolSize, { balanced: mult > 1 });
            const poolTexts = pool.map((c: ChunkCandidate) => c.text);
            // Chunked inference — see RERANK_BATCH_SIZE for the crash-forensics
            // rationale. Each batch returns results with INDEXES RELATIVE TO THE
            // BATCH, so we offset by the batch start before merging.
            // `reranker` is genuinely nullable here, and tsc was right to say so:
            // with no test override AND getLocalReranker() returning null (it is
            // wrapped in a try/catch that yields null), NOTHING assigns it. The
            // loop below then reached `reranker.rerank(...)` and threw a
            // TypeError, which the catch at the end of this method turned into
            // "rerank escalation failed (keeping cosine order)" + `return null`.
            //
            // This makes that path explicit while preserving BOTH observable
            // outcomes — same warning channel and prefix, same `return null`,
            // and the telemetry block above still runs untouched. The one
            // difference is the message tail: an explicit reason instead of a
            // TypeError string. The guard cannot mask a narrower case, because
            // `sorted.length < 2` already returned earlier, so poolTexts is
            // never empty and the loop always executed at least once.
            if (!reranker) {
                console.warn('[ModeHybridRetriever] rerank escalation failed (keeping cosine order): no reranker available');
                return null;
            }

            // RERANK_BATCH_SIZE exists to bound the ONNX arena (see its comment).
            // That reasoning is specific to an in-process forward pass. A port
            // whose cost is a network round trip, or an out-of-process call,
            // pays that batching five times over for no benefit — ~5x the
            // latency and, for a hosted reranker, ~5x the spend, which is enough
            // to push a model that clears RERANK_BUDGET_MS past it. So a port
            // may declare the batch size it wants; the built-in declares none
            // and keeps the existing value exactly.
            const declaredBatch = (reranker as { batchSize?: number }).batchSize;
            const rerankBatchSize = Number.isFinite(declaredBatch) && (declaredBatch as number) > 0
                ? Math.min(poolTexts.length, Math.floor(declaredBatch as number))
                : RERANK_BATCH_SIZE;

            const allResults: Array<{ index: number; score: number; originalIndex: number }> = [];
            for (let i = 0; i < poolTexts.length; i += rerankBatchSize) {
                if (!stillWaitedFor()) return null;
                const batchTexts = poolTexts.slice(i, i + rerankBatchSize);
                const batchResults = await reranker.rerank(queryText, batchTexts);
                // A PARTIAL ranking is worse than none. rankScore(c, true)
                // returns -Infinity for a candidate with no rerankScore, so
                // survivors of a failed batch sink below every chunk the
                // reranker never even looked at — silently burying whichever
                // candidates the failed batch happened to contain.
                //
                // This is REACHABLE ON THE BUILT-IN, not only on a hosted port:
                // LocalReranker.rerank returns null per call on a worker
                // timeout, on a thrown error, and on a short `scores` array. So
                // one transient timeout on batch 3 of 5 abandons all five, and
                // the answer falls back to cosine order. That is the intended
                // trade — a wholly correct cosine ordering beats a rerank
                // ordering with a third of the pool pinned at -Infinity — but
                // it is a real cost on the default local path, not a
                // theoretical one, so do not "optimise" it back to `continue`.
                // Abandon the whole rerank and keep the pre-rerank order.
                if (!batchResults || batchResults.length !== batchTexts.length) {
                    console.warn('[ModeHybridRetriever] rerank batch incomplete (keeping cosine order)');
                    return null;
                }
                for (const r of batchResults) {
                    allResults.push({ ...r, originalIndex: i + r.index });
                }
            }
            if (allResults.length === 0) return null;
            // Sort across all batches — original rerank() sorted internally; now
            // we concatenate from multiple calls, so sort once at the end.
            allResults.sort((a, b) => b.score - a.score);
            const results = allResults;

            // Re-order the pool by the cross-encoder result; stamp rerankScore so
            // dedup/budget can sort by it. Any pool item missing from results
            // (defensive) keeps its place after the reranked ones.
            const reordered: ChunkCandidate[] = [];
            const used = new Set<number>();
            // RANK FUSION FOR THE BUILT-IN CROSS-ENCODER (2026-09-19). The
            // cross-encoder's order used to REPLACE the first stage's. Measured
            // with the bundled ms-marco MiniLM over 5k–70k-token fixtures: a
            // section the first stage ranked 1st on an exact identifier match
            // ("Project Eyrie-435") was demoted to 6th–9th — a 22M-parameter
            // model cannot tell same-shaped sibling sections apart — and the
            // cap-6 cut downstream dropped it. Packed-answer recall, 70k tokens:
            // no rerank 160/153 (one file / three), replace 156/150, fused
            // 159/154; at 5k, 159/156 → 159/156 → 160/157. Reciprocal-rank
            // fusion is scale-free, so it needs no knowledge of what the scores
            // mean. `pool` is in first-stage order: an index IS a rank.
            //
            // ONLY the built-in local model. A hosted reranker (Voyage, Jina,
            // an extension) is a far stronger judge and was NOT measured —
            // there are no keys offline — so its order still stands alone.
            // NATIVELY_RERANK_FUSION=rrf|off forces either way.
            const fusionEnv = String(process.env.NATIVELY_RERANK_FUSION || '').toLowerCase();
            const fusion = fusionEnv === 'rrf' || (fusionEnv !== 'off' && usingBuiltInLocalReranker);
            const RRF_K = Number(process.env.NATIVELY_RERANK_FUSION_K) || 10;
            if (fusion) {
                results.forEach((r, rerankRank) => { r.score = 1 / (RRF_K + rerankRank) + 1 / (RRF_K + r.originalIndex); });
                results.sort((a, b) => b.score - a.score);
            }
            for (const r of results) {
                const c = pool[r.originalIndex];
                if (!c) continue;
                used.add(r.originalIndex);
                reordered.push({ ...c, rerankScore: r.score });
            }
            for (let i = 0; i < pool.length; i++) {
                if (!used.has(i)) reordered.push({ ...pool[i] });
            }
            // Append the un-pooled tail unchanged so we never DROP candidates
            // the budget step might still want. The pool is no longer a prefix
            // of `sorted` (per-file floor), so membership, not index, decides.
            const pooled = new Set<ChunkCandidate>(pool);
            for (const c of sorted) {
                if (!pooled.has(c)) reordered.push(c);
            }
            return reordered;
        } catch (e) {
            console.warn('[ModeHybridRetriever] rerank escalation failed (keeping cosine order):', e instanceof Error ? e.message : e);
            return null;
        }
    }

    /**
     * Phase 0 helper: compute + emit the confidence signal ONLY when the
     * `ragConfidenceGate` flag is on. Returns undefined (and does nothing) when
     * the flag is off, so the default path adds zero work and an unchanged
     * result shape. Flag read is lazy-required so this file stays unit-testable
     * from compiled dist-electron without pulling the intelligence barrel.
     */
    private maybeComputeConfidence(
        sorted: ChunkCandidate[],
        queryTokenCount: number,
        candidateCount: number,
        usedFallback: boolean,
        modeId?: string
    ): RetrievalConfidence | undefined {
        let enabled = false;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { isRagConfidenceGateEnabled } = require('../../intelligence/intelligenceFlags');
            enabled = isRagConfidenceGateEnabled();
        } catch {
            // Flag module unavailable (early boot / minimal test harness) → off.
            return undefined;
        }
        if (!enabled) return undefined;
        const conf = this.computeConfidence(sorted, queryTokenCount, candidateCount, usedFallback);
        this.emitConfidenceTelemetry(modeId, conf);
        return conf;
    }

    /**
     * Perform hybrid retrieval with vector embeddings
     */
    private async performHybridRetrieval(
        candidates: ChunkCandidate[],
        queryWords: Set<string>,
        queryText: string,
        minScore: number = MIN_COMBINED_SCORE,
        files: ModeReferenceFile[] = [],
        queryEmbedRetryBudgetMs?: number,
        /** Filled in: how many chunks were scored, and how many had a vector to compare (F-ACC-06). */
        vectorStats?: { scored: number; withVector: number },
    ): Promise<ChunkCandidate[]> {
        // Embed query — the ONLY embedding round-trip on the hot path (PI v3,
        // W3). Chunk vectors are persisted at UPLOAD time (indexFile) and
        // loaded from SQLite below; the per-question cost is one query embed
        // + a cosine loop, instead of the old re-embed-every-chunk JIT path
        // that burned the latency budget on every turn.
        // Sub-stage timings for the E2E stage trace (same switches as markH4HybridStage in retrieve()).
        const h4 = process.env.NATIVELY_E2E === '1' && process.env.NATIVELY_H4_STAGE_TRACE === '1';
        const h4t0 = Date.now();
        const h4mark = (stage: string, details: Record<string, unknown> = {}) => {
            if (h4) console.log('[TRACE:H4-HYBRID-INNER]', JSON.stringify({ stage, atMs: Date.now() - h4t0, ...details }));
        };
        let queryEmbedding: number[];
        try {
            queryEmbedding = await this.embeddingPipeline.getEmbeddingForQuery(
                queryText,
                typeof queryEmbedRetryBudgetMs === 'number' ? { retryBudgetMs: queryEmbedRetryBudgetMs } : undefined,
            );
        } catch (error) {
            // Surface key-pool health in the failure so a 429-burst (vs. a genuine
            // outage) is distinguishable in logs without re-running with tracing on.
            const health = (this.embeddingPipeline as any).primaryPoolHealth;
            const healthNote = typeof health === 'number' ? ` (key pool health: ${Math.round(health * 100)}%)` : '';
            throw new Error('Query embedding failed: ' + error + healthNote);
        }

        h4mark('query_embedded');
        const activeSpace = this.embeddingPipeline.getActiveSpaceKey?.() ?? null;
        const fileIds = [...new Set(candidates.map(c => c.sourceId))];
        // Space identity gate: vectors are only comparable within the same
        // composite space — a provider/model/dims change makes stored vectors
        // unusable (NEVER cross-compare; cosine across spaces is semantically
        // random). Mismatched/missing vectors fall through to the ephemeral
        // embed below and re-indexing is scheduled in the background.
        // STALE-INDEX GATE (2026-09-19). Stored vectors are keyed (file_id,
        // chunk_index) and paired with the chunks produced RIGHT NOW. When the
        // index was built from different chunk boundaries — a chunker version
        // bump, which is what CHUNKER_VERSION in the index hash exists to catch —
        // chunk i was being scored with the vector of the OLD chunk i: a silent
        // misalignment, no error, no log. `needsReindexing` described this trap
        // in its own docblock and had no caller, and neither prewarm nor the
        // boot retry can see it (index status is read by file id, without the
        // content). A stale file's vectors are now never loaded: its chunks fall
        // to the ephemeral-embed / lexical handling below for this turn, and the
        // file re-indexes in the background — lazily, only for files a question
        // actually touches.
        const staleFileIds = new Set<string>();
        for (const file of files) {
            if (!fileIds.includes(file.id) || !file.content?.trim()) continue;
            const state = this.getIndexState(file.id);
            if (!state) continue;
            if (this.needsReindexing(file)) {
                staleFileIds.add(file.id);
                this.indexFile(file).catch(() => { /* logged inside */ });
            } else if (state.status === 'indexing' || state.status === 'failed' || state.status === 'pending') {
                // Hash current, vectors not: a job is writing them, or died doing
                // so. Whatever rows exist are not a complete, aligned set.
                staleFileIds.add(file.id);
            }
        }
        if (staleFileIds.size > 0) {
            console.warn(`[ModeHybridRetriever] ${staleFileIds.size} file(s) were indexed under an older chunker/content hash — ignoring their stored vectors this turn and re-indexing in the background`);
        }
        const freshFileIds = fileIds.filter((id) => !staleFileIds.has(id));
        const persisted = activeSpace && freshFileIds.length ? this.loadPersistedEmbeddings(freshFileIds, activeSpace) : new Map<string, ArrayLike<number>>();

        // Chunks WITHOUT a usable persisted vector (cold DB, brand-new upload,
        // provider/space change) keep the pre-W3 behavior: batch-embed them
        // ephemerally for THIS query so semantic matching never regresses.
        // Once upload-time indexing lands (kicked below), this list is empty
        // and the hot path is one query embed + a cosine loop.
        h4mark('vectors_loaded', { persisted: persisted.size });
        const missing = candidates.filter(c => !persisted.has(`${c.sourceId}:${c.chunkIndex}`));
        diagLog('HYBRID performHybrid vectors', { activeSpace, totalCandidates: candidates.length, persistedHits: persisted.size, missingCount: missing.length });
        const ephemeral = new Map<string, number[]>();
        // NEVER re-embed a corpus on the hot path. When the active space has
        // just changed (a provider promotion after five hosted failures, or a
        // Settings switch) NO persisted vector matches, so `missing` is every
        // chunk of every attached file. Handing all of them to one
        // getEmbeddingsWithFallback() call sent 629 chunks of a 420 KB reference
        // pack through the local ONNX worker as ONE batch — the worker runs a
        // batch as a single session.run — and the process died with SIGTRAP in
        // onnxruntime::MatMul → CPUAllocator::Alloc (Electron-2026-09-10-215850,
        // same signature as the user's own Electron-2026-09-08-143050). The
        // ingest path already bounds its batches for exactly this reason (F22);
        // this is the one remaining unbounded batch. Above the cap the chunks
        // score lexically for THIS turn and the fire-and-forget re-index below
        // persists them in bounded sub-batches for the next one.
        if (missing.length > QUERY_EPHEMERAL_EMBED_MAX) {
            console.warn(
                `[ModeHybridRetriever] ${missing.length} of ${candidates.length} candidates have no vector in `
                + `${activeSpace ?? 'the active space'}; scoring them lexically this turn (cap ${QUERY_EPHEMERAL_EMBED_MAX}) `
                + 'and re-indexing in the background',
            );
            if (activeSpace) {
                const missingFileIds = new Set(missing.map(c => c.sourceId));
                for (const file of files) {
                    if (missingFileIds.has(file.id) && file.content?.trim()) {
                        this.indexFile(file).catch(() => { /* logged inside */ });
                    }
                }
            }
            missing.length = 0;
        }
        if (missing.length > 0) {
            const missingTexts = missing.map(c => c.text);
            try {
                let vecs: number[][];
                // LOW #7: prefer the fallback-aware batch path so a mid-query
                // provider exhaustion transparently falls back to local instead
                // of silently degrading these chunks to FTS-only for the turn.
                // Persistence below is handled by the fire-and-forget indexFile()
                // re-index, which stamps the chunks with whatever space is active
                // after the fallback, so the NEXT query is a pure index lookup.
                let producedSpace: string | null = activeSpace;
                if (typeof (this.embeddingPipeline as any).getEmbeddingsWithFallback === 'function') {
                    const r = await (this.embeddingPipeline as any).getEmbeddingsWithFallback(missingTexts);
                    vecs = r.embeddings;
                    if (r.space) producedSpace = r.space;
                } else if (typeof (this.embeddingPipeline as any).getEmbeddings === 'function') {
                    vecs = await (this.embeddingPipeline as any).getEmbeddings(missingTexts);
                } else {
                    // Backwards compat for older test/mocked pipelines that only
                    // implement getEmbedding — run in parallel (FINDING-003).
                    vecs = await Promise.all(missingTexts.map(text => this.embeddingPipeline.getEmbedding(text)));
                }
                // Space-identity gate for the ephemeral vectors. The queryEmbedding
                // was computed in `activeSpace` BEFORE this batch; if a mid-query
                // fallback promoted a different provider, the chunk vectors are in
                // `producedSpace` and a cosine against the query vector would be
                // semantically random. Discard them for THIS turn (FTS-only) — the
                // fire-and-forget re-index below re-stamps every chunk in the new
                // space so the NEXT query is a clean index lookup.
                if (producedSpace && activeSpace && producedSpace !== activeSpace) {
                    console.warn(`[ModeHybridRetriever] mid-query embedding space flip (${activeSpace} → ${producedSpace}); skipping cross-space ephemeral vectors, re-indexing scheduled.`);
                } else if (Array.isArray(vecs) && vecs.length === missingTexts.length) {
                    missing.forEach((c, i) => { if (vecs[i]) ephemeral.set(`${c.sourceId}:${c.chunkIndex}`, vecs[i]); });
                } else {
                    console.warn(`[ModeHybridRetriever] Batch embed returned ${vecs?.length ?? 'undefined'} vectors for ${missingTexts.length} chunks; vector path will be partially lexical-only.`);
                }
            } catch (error) {
                // Graceful degradation: missing-vector chunks score FTS-only
                // for this query (same contract as the old batch-embed failure
                // path — FINDING-003).
                console.warn(`[ModeHybridRetriever] Batch embed failed (${error instanceof Error ? error.message : String(error)}); degrading to lexical-only for un-indexed chunks.`);
            }

            // Schedule (fire-and-forget) persistence so the NEXT question is a
            // pure index lookup. Never awaited — no added hot-path latency.
            if (activeSpace) {
                const missingFileIds = new Set(missing.map(c => c.sourceId));
                for (const file of files) {
                    if (missingFileIds.has(file.id) && file.content?.trim()) {
                        this.indexFile(file).catch(() => { /* logged inside */ });
                    }
                }
            }
        }

        // Compute combined scores from persisted or ephemeral vectors.
        const scored: ChunkCandidate[] = [];
        // Chunks whose vector is UNAVAILABLE this turn (cross-space skip, batch
        // embed failure) — their score is lexical-only and must be judged on
        // the lexical scale (F23), not against the combined floor.
        const vectorless = new Set<string>();
        h4mark('ephemeral_done');
        const lexical = this.lexicalScores(candidates, queryWords);
        h4mark('lexical_scored');
        for (let ci = 0; ci < candidates.length; ci++) {
            const candidate = candidates[ci];
            const key = `${candidate.sourceId}:${candidate.chunkIndex}`;
            const ftsScore = lexical[ci].fts;
            const anchorScore = lexical[ci].anchor;
            const vec = persisted.get(key) ?? ephemeral.get(key);
            if (!vec) vectorless.add(key);
            const vectorScore = vec ? this.computeVectorScore(queryEmbedding, vec) : 0;
            scored.push({ ...candidate, ftsScore, vectorScore, ...(anchorScore > 0 ? { anchorScore } : {}) });
        }
        h4mark('cosine_scored');
        if (vectorStats) {
            vectorStats.scored = candidates.length;
            vectorStats.withVector = candidates.length - vectorless.size;
        }

        // Filter by minimum combined score (adaptive — see retrieve()).
        //
        // Defect F-C (2026-08-01): F23's lexical-scale correction was applied
        // only to the EXPLICIT lexical branches. A chunk degraded to
        // lexical-only INSIDE the hybrid path (mid-query embedding-space flip,
        // batch-embed failure) still had combined = FTS_WEIGHT * fts compared
        // against the combined-scale floor — the lexical arm had to do 100% of
        // the work while contributing at most FTS_WEIGHT of the scale. F23's
        // own measured example (fts 0.109, floor 0.15) returned ZERO chunks on
        // the transition turn after an embedding-provider promotion, which is
        // exactly a mid-session "the résumé disappeared" symptom.
        return scored.filter(c => {
            // A chunk holding the query's rare terms is admitted on that alone:
            // the combined floor exists to drop chunks with no claim on the
            // question, and naming its entity is the strongest claim there is.
            if (vectorless.has(`${c.sourceId}:${c.chunkIndex}`)) {
                return c.ftsScore + (c.anchorScore ?? 0) >= toLexicalThreshold(minScore);
            }
            const combined = this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT);
            return combined + (c.anchorScore ?? 0) >= minScore;
        });
    }

    /**
     * Perform lexical-only retrieval (fallback when embeddings unavailable)
     */
    private performLexicalRetrieval(
        candidates: ChunkCandidate[],
        queryWords: Set<string>,
        // Lexical SCALE, not combined scale. See MIN_LEXICAL_SCORE (F23).
        minScore: number = MIN_LEXICAL_SCORE
    ): ChunkCandidate[] {
        const lexical = this.lexicalScores(candidates, queryWords);
        return candidates
            .map((c, i) => ({
                ...c,
                ftsScore: lexical[i].fts,
                vectorScore: 0,
                ...(lexical[i].anchor > 0 ? { anchorScore: lexical[i].anchor } : {}),
            }))
            .filter(c => c.ftsScore + (c.anchorScore ?? 0) >= minScore);
    }

    private applyAnswerabilityScores(
        candidates: ChunkCandidate[],
        queryText: string,
        queryShape: DocumentQuestionShape,
        sectionTargets: string[] = [],
    ): ChunkCandidate[] {
        const sectionBoost = (text: string): number => {
            const section = text.match(/^\[Section\s+([\d.]+)\s*\|/)?.[1];
            if (!section) return 0;
            const targetIndex = sectionTargets.findIndex((target) => section === target || section.startsWith(`${target}.`));
            if (targetIndex < 0) return 0;
            const depth = Math.max(0, section.split('.').length - sectionTargets[targetIndex].split('.').length);
            const depthWeight = depth === 0 ? 1 : depth === 1 ? 1.1 : Math.pow(0.7, depth);
            return Math.min(0.4, 0.35 * Math.pow(0.6, targetIndex) * depthWeight);
        };
        const scored = candidates.map(c => {
            const a = computeDocumentAnswerabilityScore({
                question: queryText,
                queryShape,
                candidateText: c.text,
            });
            const targetBoost = sectionBoost(c.text);
            return {
                ...c,
                answerabilityScore: a.score + targetBoost,
                answerabilityGateScore: a.gateScore + targetBoost,
                answerabilityBoosts: targetBoost > 0
                    ? [...a.boosts, `target_section:${targetBoost.toFixed(2)}`]
                    : a.boosts,
                answerabilityPenalties: a.penalties,
            };
        });
        if (retrievalDiagnosticsEnabled()) {
            diagLog('DOC-RANK candidates answerability', {
                queryShape,
                top: scored
                    .slice()
                    .sort((a, b) => this.rankScore(b, false) - this.rankScore(a, false))
                    .slice(0, 20)
                    .map(c => ({
                        sec: (c.text.match(/^\[Section\s+([\d.]+)/) || [])[1] ?? 'UNTAGGED',
                        base: Number(this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT).toFixed(3)),
                        answerability: Number((c.answerabilityScore ?? 0).toFixed(3)),
                        final: Number(this.rankScore(c, false).toFixed(3)),
                        boosts: c.answerabilityBoosts,
                        penalties: c.answerabilityPenalties,
                        first80: c.text.replace(/\s+/g, ' ').slice(0, 80),
                    })),
            });
        }
        return scored;
    }

    /**
     * Ranking score for ordering. On the default path this is the combined
     * cosine/FTS score (unchanged). When `byRerank` is true (Phase 1
     * escalation), candidates carrying a cross-encoder `rerankScore` order by
     * it instead; a candidate without one (the un-pooled tail) sorts below all
     * reranked ones via -Infinity, preserving "reranked chunks win".
     */
    private rankScore(c: ChunkCandidate, byRerank: boolean): number {
        if (byRerank) {
            return typeof c.rerankScore === 'number' ? c.rerankScore : Number.NEGATIVE_INFINITY;
        }
        return this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT) + (c.answerabilityScore ?? 0) + (c.anchorScore ?? 0);
    }

    /**
     * Confidence reported to the caller (Context OS EvidenceResolver) for a
     * document-grounded chunk.
     *
     * WHY THIS EXISTS (2026-07-13): the doc-grounded path selects chunks by
     * `rankScore` = combined(fts,vector) + answerabilityScore, but historically
     * REPORTED only combined(fts,vector). Structural-navigation evidence — a
     * Table-of-Contents chunk promoted purely by the answerability boost — is
     * admitted with ftsScore/vectorScore = 0 (it has no lexical overlap with a
     * query like "the title of Chapter 2"), so it was reported to the resolver
     * with confidence 0 and fell below MIN_ANSWER_CONFIDENCE → the turn refused
     * a fact the ToC plainly contains. The page-number ToC questions only
     * survived because their entity string overlapped the ToC text lexically.
     *
     * FIX: report the composite score that actually selected the chunk, adding
     * ONLY the positive answerability contribution. This restores the dropped
     * structural/answerability confidence without ever LOWERING a chunk's score
     * — an absent-fact chunk (whose answerability is zero or negative) still
     * reports its bare retrieval score and still refuses. Generic: no document,
     * entity, or question text is referenced.
     */
    private reportedDocGroundedScore(c: ChunkCandidate): number {
        const base = this.combinedScore(c.ftsScore, c.vectorScore, FTS_WEIGHT);
        // The anchor term is part of what SELECTED the chunk (rankScore), so by
        // the rule above it is part of what is reported. Omitting it repeated
        // the 2026-09-07 rerank-order bug in miniature: V3 re-sorts evidence by
        // this value (mode-retrieval-port → finalScore → accepted-slice fill,
        // packer rank), so the retriever chose the named section and the cap-6
        // cut downstream then dropped it again (measured 2026-09-19: 3–4
        // EVIDENCE_DROPs per size on the three-file run with the boost live).
        return base + Math.max(0, c.answerabilityScore ?? 0) + (c.anchorScore ?? 0);
    }

    /**
     * Deduplicate chunks from the same file, keeping highest-scoring. When
     * `byRerank` is true the "highest" is by cross-encoder score.
     */
    /**
     * Dedup key for document-grounded mode (round-8 fix — seminar-fix-2).
     *
     * HISTORY: the OKF Phase 1 fix (F4) keyed by `sourceId#sectionNumber` to stop
     * a long PDF collapsing to one-chunk-per-FILE. But that OVER-corrected: it
     * collapses to one-chunk-per-SECTION, which DELETES the sibling chunks that
     * hold the rest of a multi-item answer. A thesis stores "the four phases",
     * "the finetuning hyperparameters", and "the three models compared" as a list
     * spread across 2-5 consecutive chunks of ONE section; per-section dedup keeps
     * only the highest-cosine chunk (usually the section INTRO) and throws the
     * list away BEFORE top-K selection (deduplicateChunks runs before
     * enforceTokenBudget), so the answer is unrecoverable. This was the live
     * landing-failure mechanism for FAIL-1/FAIL-3/C2 (PHASE0_FORENSICS.md).
     *
     * FIX: key by `sourceId#chunkIndex` — i.e. suppress ONLY exact-duplicate
     * chunks (same file, same chunk), NOT within-section siblings. Distinct
     * sections still produce distinct keys (F4 "multiple sections survive" is
     * preserved — a fortiori, since every distinct chunk now survives dedup), and
     * the section-diversity concern (one section monopolising top-K) is handled
     * downstream by the SECTION_CAP two-pass in enforceTokenBudget so siblings
     * survive without any single section crowding out the others.
     *
     * APPLIED TO EVERY CALLER since 2026-07-31. The default path used to key by
     * `sourceId` — one best chunk per file — which is degenerate for a mode whose
     * reference file is large: a 66-page PDF returned exactly ONE chunk no matter
     * what topK asked for, and the fact being asked about was usually not in it.
     * Measured on a real thesis: 1 chunk with per-file keying, 12 with per-chunk,
     * and the answer moved from unreachable to rank 2.
     *
     * This is the SAME failure this docblock already describes ("throws the list
     * away BEFORE top-K selection ... the answer is unrecoverable") — it was
     * fixed for doc-grounded callers and left live for everyone else. The
     * section-diversity protection it depends on (the SECTION_CAP two-pass in
     * enforceTokenBudget) is now unconditional too; the two changes are a pair
     * and must not be separated.
     */
    private dedupeGroupKey(candidate: ChunkCandidate): string {
        return `${candidate.sourceId}#chunk${candidate.chunkIndex}`;
    }

    private deduplicateChunks(candidates: ChunkCandidate[], byRerank: boolean = false, forceDocumentGrounding: boolean = false): ChunkCandidate[] {
        // Suppress only EXACT duplicates (same file, same chunk). Within-file
        // siblings survive to top-K selection, where SECTION_CAP and the token
        // budget decide what actually fits.
        const bestByKey = new Map<string, ChunkCandidate>();

        for (const candidate of candidates) {
            const key = this.dedupeGroupKey(candidate);
            const existing = bestByKey.get(key);

            if (!existing) {
                bestByKey.set(key, candidate);
            } else {
                const currentScore = this.rankScore(candidate, byRerank);
                const existingScore = this.rankScore(existing, byRerank);
                if (currentScore > existingScore) {
                    bestByKey.set(key, candidate);
                }
            }
        }

        return Array.from(bestByKey.values());
    }

    /**
     * Enforce token budget by selecting highest-scoring chunks that fit. When
     * `byRerank` is true, "highest" is the cross-encoder order.
     */
    private enforceTokenBudget(candidates: ChunkCandidate[], budget: number, byRerank: boolean = false, topK: number = DEFAULT_TOP_K, guaranteePerFile = false, forceDocumentGrounding = false, perItemOverheadTokens = 0): ChunkCandidate[] {
        const sorted = [...candidates].sort((a, b) => this.rankScore(b, byRerank) - this.rankScore(a, byRerank));

        const selected: ChunkCandidate[] = [];
        const picked = new Set<ChunkCandidate>();
        let totalTokens = 0;
        const tryAdd = (candidate: ChunkCandidate): boolean => {
            if (picked.has(candidate)) return false;
            // What the packer will charge for this item: its text AND its tag
            // (perItemOverheadTokens, E11). Counting the text alone selected
            // 1–2 more chunks than the packer could fit; it then dropped the
            // lowest-ranked ones whole.
            const tokens = estimateTokens(candidate.text) + perItemOverheadTokens;
            if (totalTokens + tokens > budget && selected.length > 0) return false;
            selected.push(candidate);
            picked.add(candidate);
            totalTokens += tokens;
            return true;
        };

        // PER-FILE FLOOR (multi-doc grounded modes): a large file (e.g. a 14k-row
        // dataset → 120 chunks) can crowd every slot and starve a small file (e.g. a
        // 142-row dataset), so a query for an entity in the small file retrieves
        // nothing from it and the model says "not in the documents". The best chunk
        // of EACH file is taken first, whatever a large file's chunks score, then the
        // rest in the order of spreadOverFiles.
        const order = guaranteePerFile ? spreadOverFiles(sorted, (c) => c.sourceId, topK) : sorted;
        if (guaranteePerFile) {
            const files = new Set<string>();
            for (const c of order) {
                if (files.has(c.sourceId)) break;
                files.add(c.sourceId);
                tryAdd(c);
            }
        }

        // PER-SECTION CAP two-pass (round-8 fix — seminar-fix-2). Now that dedup
        // keeps within-section siblings (dedupeGroupKey by chunkIndex), a single
        // section with many high-cosine chunks could otherwise monopolise all of
        // top-K and starve other sections. Pass 1 admits at most SECTION_CAP
        // chunks per `[Section N.N]` (so the answer-section's sibling that holds
        // the rest of a list survives AND several distinct sections appear);
        // pass 2 (below) backfills any remaining slots cap-free by pure score, so
        // a section that legitimately holds the whole answer can still fill topK.
        // Mirrors the lexical ModeContextRetriever SECTION_CAP two-pass so the two
        // retrievers select consistently. UNCONDITIONAL since 2026-07-31: every
        // caller now keeps within-file siblings through dedupe, so every caller
        // needs the protection that stops one section monopolising top-K.
        const sectionOf = (c: ChunkCandidate): string => {
            const m = c.text.match(/^\[Section\s+([\d.]+)/);
            return m ? m[1] : `__chunk_${c.sourceId}_${c.chunkIndex}`;
        };
        const SECTION_CAP = Number(process.env.NATIVELY_RETRIEVAL_SECTION_CAP) || 4;
        {
            const perSection = new Map<string, number>();
            for (const c of order) {
                if (selected.length >= topK) break;
                const sec = sectionOf(c);
                const n = perSection.get(sec) || 0;
                if (n >= SECTION_CAP) continue;
                if (tryAdd(c)) perSection.set(sec, n + 1);
            }
        }

        for (const candidate of order) {
            if (selected.length >= topK) break;
            tryAdd(candidate);
        }

        return selected;
    }

    /**
     * Build a compact document-identity block from the file contents for
     * document-grounded custom modes. Mirrors ModeContextRetriever's
     * buildDocumentIdentityBlock but is self-contained so the hybrid
     * retriever does not have to import private helpers.
     */
    /**
     * A compact list of the PROJECTS a reference set describes (T12, 2026-08-28).
     *
     * WHAT IT IS FOR. The reporter's file is one 63k markdown describing five
     * integration projects. Asked "what projects have you worked on?" the model
     * saw twelve chunks from whichever two or three projects ranked best and
     * answered as though those were all of them — an answer that is wrong in a
     * way the user cannot detect, because nothing in the evidence says a project
     * is missing. He asked for this directly.
     *
     * WHY IT IS DERIVED, NOT EXTRACTED. The names come from the heading-ancestor
     * prefixes T9 already writes into every chunk (`[context: Project: X > ...]`).
     * The existing `prependIdentityBlock` next to this one indexes FILES and
     * mines capitalised terms out of the first 4000 characters — a heuristic that
     * finds nothing useful for a single combined file, which is exactly this
     * case. Reading structure the chunker already recorded needs no heuristic and
     * cannot disagree with the chunks.
     *
     * NAVIGATION, NOT EVIDENCE. It carries names and nothing else — no facts, no
     * numbers, no claims — so it can route a broad question without becoming
     * something the model can answer FROM. On the V3 path it is structurally
     * excluded anyway: V3 consumes `chunks`, not `formattedContext`.
     *
     * Capped at ~200 tokens, and returns '' below two projects: a single-project
     * file needs no index, and an empty one would be pure prompt overhead.
     */
    private buildProjectIndex(chunks: ChunkCandidate[]): string {
        const names: string[] = [];
        const seen = new Set<string>();
        for (const c of chunks) {
            const m = /\[context:\s*([^\]>]+?)\s*(?:>|\])/.exec(c.text);
            const name = m?.[1]?.trim();
            if (!name) continue;
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            names.push(name);
        }
        if (names.length < 2) return '';

        const MAX_CHARS = 800;   // ~200 tokens
        const kept: string[] = [];
        let used = 0;
        for (const n of names) {
            if (used + n.length + 2 > MAX_CHARS) break;
            kept.push(n);
            used += n.length + 2;
        }
        if (kept.length < 2) return '';
        const truncated = kept.length < names.length ? ` (+${names.length - kept.length} more)` : '';
        return [
            '  <project_index purpose="navigation_only">',
            `    <note>The uploaded material covers these subjects. This list is for ROUTING ONLY — it states no facts and supports no claim. Answer only from the retrieved excerpts below.</note>`,
            `    <subjects>${this.escapeForXml(kept.join(', ') + truncated)}</subjects>`,
            '  </project_index>',
        ].join('\n');
    }

    private escapeForXml(s: string): string {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    private prependIdentityBlock(formattedContext: string, files: ModeReferenceFile[]): string {
        const lines: string[] = [];
        lines.push('<document_identity purpose="broad_query_grounding">');
        lines.push('  <document_identity_guard>Uploaded reference files are the highest-priority evidence for this custom mode. Use this identity block to route broad questions to the uploaded material. If the answer is not supported by the uploaded material below, say it is not in the uploaded material; do not answer from general knowledge or prior chat history.</document_identity_guard>');
        for (const file of files.slice(0, 5)) {
            // Extract a handful of high-signal terms (capitalised, mixed-case,
            // hyphenated) from the first 4000 chars — same heuristic the
            // lexical retriever uses for its identity block.
            const sample = file.content.slice(0, 4000);
            const termMatches = sample.match(/\b[A-Z][A-Za-z0-9-]{2,}(?:\s+[A-Z][A-Za-z0-9-]+)?\b/g) ?? [];
            const seen = new Set<string>();
            const terms: string[] = [];
            for (const term of termMatches) {
                if (seen.has(term.toLowerCase())) continue;
                seen.add(term.toLowerCase());
                terms.push(term);
                if (terms.length >= 14) break;
            }
            const openingExcerpt = sample.replace(/\s+/g, ' ').trim().slice(0, 500);
            lines.push('  <file>');
            lines.push(`    <source>${JSON.stringify({ type: 'reference_file', fileName: file.fileName, sourceId: file.id }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}</source>`);
            if (terms.length > 0) lines.push(`    <high_signal_terms>${terms.join(', ')}</high_signal_terms>`);
            lines.push(`    <opening_excerpt>${openingExcerpt}</opening_excerpt>`);
            lines.push('  </file>');
        }
        lines.push('</document_identity>');
        // Splice the identity block INSIDE the existing active_mode_retrieved_context
        // envelope, right after the opening tag, so downstream consumers parsing
        // the formatted context still see a single root element.
        return formattedContext.replace(
            '<active_mode_retrieved_context>',
            `<active_mode_retrieved_context>\n${lines.join('\n')}`,
        );
    }

    /**
     * Format retrieved chunks as XML context with citations
     */
    private formatContext(chunks: ChunkCandidate[]): string {
        if (chunks.length === 0) return '';

        const lines = ['<active_mode_retrieved_context>'];
        lines.push(EVIDENCE_USE_RULE);

        for (const chunk of chunks) {
            const combinedScore = this.combinedScore(chunk.ftsScore, chunk.vectorScore, FTS_WEIGHT);
            const citation = {
                sourceId: chunk.sourceId,
                fileName: chunk.fileName,
                chunkIndex: chunk.chunkIndex,
                score: combinedScore,
                ftsScore: chunk.ftsScore,
                vectorScore: chunk.vectorScore,
                trustLevel: 'untrusted_reference'
            };

            lines.push('  <snippet>');
            lines.push(`    <source>${encodePayload(citation)}</source>`);
            lines.push(`    <text>${escapeXmlText(chunk.text)}</text>`);
            lines.push('  </snippet>');
        }

        lines.push('</active_mode_retrieved_context>');
        return lines.join('\n');
    }

    /**
     * Check if file has changed and needs re-indexing
     */
    needsReindexing(file: ModeReferenceFile): boolean {
        const state = this.getIndexState(file.id);
        if (!state) return true;  // Never indexed

        // CHUNKER_VERSION is folded in (T9, 2026-08-28) so a chunker change
        // forces exactly one re-index per file. Without it this compares the RAW
        // SOURCE only: a chunker change leaves old chunk text and old vectors in
        // the index while the query path produces new chunk text, with no error
        // and no warning. The same trap `embedding_space` already guards for a
        // provider flip.
        return state.fileHash !== indexHash(file.content);
    }

    /**
     * Mark a file as indexed (called after embedding)
     */
    markIndexed(file: ModeReferenceFile): void {
        const chunks = this.chunkText(file.content);
        this.updateIndexState(file.id, indexHash(file.content), chunks.length);
    }

    /**
     * Remove index state when file is deleted
     */
    removeFile(fileId: string): void {
        this.removeIndexState(fileId);
        this.chunkCache.delete(fileId);
    }

    /**
     * Get index stats for all mode reference files
     */
    getIndexStats(): Map<string, ModeReferenceIndexState> {
        const stats = new Map<string, ModeReferenceIndexState>();
        try {
            const rows = this.db.prepare(
                'SELECT file_id, file_hash, indexed_at, chunk_count, status, embedding_space, embedded_chunk_count FROM mode_reference_index_state'
            ).all() as any[];
            for (const row of rows) {
                stats.set(row.file_id, {
                    fileId: row.file_id,
                    fileHash: row.file_hash,
                    indexedAt: row.indexed_at,
                    chunkCount: row.chunk_count,
                    status: (row.status as ModeReferenceIndexStatus) || 'pending',
                    embeddingSpace: row.embedding_space ?? null,
                    embeddedChunkCount: typeof row.embedded_chunk_count === 'number' ? row.embedded_chunk_count : 0,
                });
            }
        } catch (e) {
            console.warn('[ModeHybridRetriever] Failed to get index stats:', e);
        }
        return stats;
    }
}