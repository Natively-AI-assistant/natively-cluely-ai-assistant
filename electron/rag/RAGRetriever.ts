import { VectorStore, ScoredChunk } from './VectorStore';
import { EmbeddingPipeline } from './EmbeddingPipeline';
import { formatChunkForContext } from './SemanticChunker';
// Phase 3 (semantic-retrieval repair, 2026-08-13): minSimilarity resolved per
// embedding space (legacy 0.25 for every space until telemetry calibrates).
import { resolveMinSimilarity } from '../llm/semanticAdmissionGate';

/**
 * Query intent types for biasing retrieval strategy
 * Detected via regex patterns, not LLM
 */
export type QueryIntent =
    | 'decision_recall'   // "What did we decide?"
    | 'speaker_lookup'    // "What did X say?"
    | 'action_items'      // "What are my action items?"
    | 'summary'           // "Summarize..."
    | 'open_question';    // Default fallback

export interface RetrievalOptions {
    meetingId?: string;           // For meeting-scoped queries
    /** Global search limited to these meetings (a folder). Empty finds nothing. */
    meetingIds?: string[];
    maxTokens?: number;           // Context token budget (default: 1500)
    topK?: number;                // Initial retrieval count (default: 8)
    recencyWeight?: number;       // 0-1, how much to weight recent (default: 0.3)
    intent?: QueryIntent;         // Override detected intent
    /**
     * The caller's budget for embedding the query (EmbeddingPipeline
     * retryBudgetMs): attempt 1 runs, retries only when they still fit. A live
     * answer passes its retrieval budget; absent = the full 3-attempt ladder.
     */
    queryEmbedRetryBudgetMs?: number;
}

export interface RetrievedContext {
    chunks: ScoredChunk[];
    formattedContext: string;
    totalTokens: number;
    meetingIds: string[];
    intent: QueryIntent;          // Detected query intent for prompt hints
}


/** The closest pieces a question over all meetings reads, near enough or not. */
const ALWAYS_READ = 4;

/**
 * RAGRetriever - Orchestrates the retrieval pipeline
 * 
 * Flow:
 * 1. Embed user query
 * 2. Retrieve candidate chunks from VectorStore
 * 3. Re-rank by relevance + recency
 * 4. Assemble context within token budget
 */
export class RAGRetriever {
    private vectorStore: VectorStore;
    private embeddingPipeline: EmbeddingPipeline;

    constructor(vectorStore: VectorStore, embeddingPipeline: EmbeddingPipeline) {
        this.vectorStore = vectorStore;
        this.embeddingPipeline = embeddingPipeline;
    }

    /** When each selected chunk's meeting began, so its header can show time into the meeting. */
    private meetingStartTimes(chunks: ScoredChunk[]): Map<string, number> {
        try {
            return this.vectorStore.getMeetingStartTimes([...new Set(chunks.map(c => c.meetingId))]);
        } catch {
            return new Map();
        }
    }

    /**
     * Retrieve relevant context for a query
     */
    async retrieve(
        query: string,
        options: RetrievalOptions = {}
    ): Promise<RetrievedContext> {
        const {
            meetingId,
            maxTokens = 1500,
            topK = 8,
            recencyWeight = 0.3,
            intent: overrideIntent
        } = options;

        // Detect query intent (can be overridden)
        const intent = overrideIntent || this.detectIntent(query);

        // 1. Embed the query
        let queryEmbedding: number[];
        try {
            queryEmbedding = await this.embeddingPipeline.getEmbeddingForQuery(
                query,
                typeof options.queryEmbedRetryBudgetMs === 'number' ? { retryBudgetMs: options.queryEmbedRetryBudgetMs } : undefined,
            );
        } catch (error) {
            console.error('[RAGRetriever] Failed to embed query:', error);
            // Return empty context on embedding failure
            return {
                chunks: [],
                formattedContext: '',
                totalTokens: 0,
                meetingIds: [],
                intent
            };
        }

        // 2. Retrieve candidates (over-fetch for reranking)
        const spaceKey = this.embeddingPipeline.getActiveSpaceKey();
        let candidates = await this.vectorStore.searchSimilar(queryEmbedding, {
            meetingId,
            limit: topK * 2,
            minSimilarity: resolveMinSimilarity(spaceKey),
            spaceKey
        });

        if (candidates.length === 0) {
            console.log('[RAGRetriever] No similar chunks found');
            return {
                chunks: [],
                formattedContext: '',
                totalTokens: 0,
                meetingIds: [],
                intent
            };
        }

        // 3. Re-rank by relevance + recency
        const now = Date.now();
        candidates = candidates.map(chunk => ({
            ...chunk,
            finalScore: this.computeFinalScore(chunk, now, recencyWeight)
        }));

        candidates.sort((a, b) => (b.finalScore || 0) - (a.finalScore || 0));

        // 4. Select top-K within token budget
        const selected: ScoredChunk[] = [];
        let totalTokens = 0;

        for (const chunk of candidates) {
            if (totalTokens + chunk.tokenCount > maxTokens) {
                // Skip if we already have minimum content
                if (selected.length >= topK / 2) break;
                continue;
            }

            selected.push(chunk);
            totalTokens += chunk.tokenCount;

            if (selected.length >= topK) break;
        }

        // 5. Sort selected by timestamp for coherent reading
        selected.sort((a, b) => a.startMs - b.startMs);

        // 6. Format context
        const starts = this.meetingStartTimes(selected);
        const formattedContext = selected
            .map(chunk => formatChunkForContext(chunk, starts.get(chunk.meetingId)))
            .join('\n\n');

        return {
            chunks: selected,
            formattedContext,
            totalTokens,
            meetingIds: [...new Set(selected.map(c => c.meetingId))],
            intent
        };
    }

    /**
     * Retrieve with summaries for global search
     * Combines chunk search with meeting summary search
     */
    async retrieveGlobal(
        query: string,
        options: RetrievalOptions = {}
    ): Promise<RetrievedContext> {
        const {
            maxTokens = 1500,
            topK = 8,
            recencyWeight = 0.3,
            intent: overrideIntent
        } = options;

        // Detect query intent
        const intent = overrideIntent || this.detectIntent(query);

        // Embed query
        let queryEmbedding: number[];
        try {
            queryEmbedding = await this.embeddingPipeline.getEmbeddingForQuery(
                query,
                typeof options.queryEmbedRetryBudgetMs === 'number' ? { retryBudgetMs: options.queryEmbedRetryBudgetMs } : undefined,
            );
        } catch (error) {
            console.error('[RAGRetriever] Failed to embed query:', error);
            return {
                chunks: [],
                formattedContext: '',
                totalTokens: 0,
                meetingIds: [],
                intent
            };
        }

        // Search both chunks and summaries
        const spaceKey = this.embeddingPipeline.getActiveSpaceKey();
        // The four closest are read however far they are. A short meeting is one piece about many
        // subjects and close to none of them: "Who owns the rollout plan?" reached 0.23 of 0.25, and
        // "That didn't come up in your meetings" was the answer although it had been said. The model
        // says when they do not answer the question (asked with 11 things never said, 2026-12-26: none
        // was made up).
        const near = resolveMinSimilarity(spaceKey);
        const closest = await this.vectorStore.searchSimilar(queryEmbedding, {
            limit: topK * 2,
            minSimilarity: -1,
            spaceKey,
            ...(options.meetingIds ? { meetingIds: options.meetingIds } : {}),
        });
        const chunkResults = closest.filter(chunk => chunk.similarity >= near);

        const summaryResults = await this.vectorStore.searchSummaries(queryEmbedding, 5, spaceKey, options.meetingIds);

        // Get meeting IDs from top summaries
        const relevantMeetingIds = new Set(summaryResults.map(s => s.meetingId));

        // Boost chunks from meetings with matching summaries
        const boostedChunks = chunkResults.map(chunk => ({
            ...chunk,
            similarity: relevantMeetingIds.has(chunk.meetingId)
                ? chunk.similarity * 1.2  // 20% boost
                : chunk.similarity
        }));

        // Re-rank
        const now = Date.now();
        const ranked = boostedChunks.map(chunk => ({
            ...chunk,
            finalScore: this.computeFinalScore(chunk, now, recencyWeight)
        }));

        ranked.sort((a, b) => (b.finalScore || 0) - (a.finalScore || 0));

        // Behind them those that were not near enough, the closest first: this far off, how recent
        // a piece is would decide on its own.
        for (const chunk of closest.slice(0, ALWAYS_READ)) {
            if (chunk.similarity < near) ranked.push({ ...chunk, finalScore: chunk.similarity });
        }

        // Select within budget
        const selected: ScoredChunk[] = [];
        let totalTokens = 0;

        for (const chunk of ranked) {
            if (totalTokens + chunk.tokenCount > maxTokens) {
                if (selected.length >= topK / 2) break;
                continue;
            }

            selected.push(chunk);
            totalTokens += chunk.tokenCount;

            if (selected.length >= topK) break;
        }

        // Group by meeting for coherent output
        const byMeeting = new Map<string, ScoredChunk[]>();
        for (const chunk of selected) {
            if (!byMeeting.has(chunk.meetingId)) {
                byMeeting.set(chunk.meetingId, []);
            }
            byMeeting.get(chunk.meetingId)!.push(chunk);
        }

        // Format with meeting grouping
        const contextParts: string[] = [];
        const starts = this.meetingStartTimes(selected);
        for (const [meetingId, chunks] of byMeeting) {
            // Sort chunks within meeting by timestamp
            chunks.sort((a, b) => a.startMs - b.startMs);
            const chunkTexts = chunks.map(c => formatChunkForContext(c, starts.get(meetingId))).join('\n');
            contextParts.push(`--- Meeting ${meetingId} ---\n${chunkTexts}`);
        }

        return {
            chunks: selected,
            formattedContext: contextParts.join('\n\n'),
            totalTokens,
            meetingIds: [...byMeeting.keys()],
            intent
        };
    }

    /**
     * Compute final score combining relevance and recency
     */
    private computeFinalScore(
        chunk: ScoredChunk,
        now: number,
        recencyWeight: number
    ): number {
        // Recency: decay over 7 days (half-life)
        const ageMs = now - chunk.startMs;
        const ageHours = ageMs / (1000 * 60 * 60);
        const recencyScore = Math.exp(-ageHours / 168);  // 168 hours = 7 days

        // Combined score
        const relevanceWeight = 1 - recencyWeight;
        return (relevanceWeight * chunk.similarity) + (recencyWeight * recencyScore);
    }

    /**
     * Detect query intent for biasing retrieval strategy
     * Uses regex patterns, not LLM - fast and deterministic
     */
    detectIntent(query: string): QueryIntent {
        const lower = query.toLowerCase();

        // Decision patterns
        if (/\b(decide|decision|agreed|conclusion|settled|determined|resolved)\b/.test(lower) ||
            /what did we (decide|agree|conclude)/.test(lower) ||
            /did we (decide|agree|settle)/.test(lower)) {
            return 'decision_recall';
        }

        // Speaker lookup patterns
        if (/\b(said|mentioned|told|asked|suggested|proposed|pointed out)\b/.test(lower) &&
            /\b(he|she|they|\w+)\s+(said|mentioned|told|asked)/.test(lower)) {
            return 'speaker_lookup';
        }
        if (/what did (\w+|he|she|they) say/.test(lower) ||
            /who said/.test(lower)) {
            return 'speaker_lookup';
        }

        // Action items patterns
        if (/\b(action|task|todo|to-do|follow[- ]?up|next step|assigned|deadline)\b/.test(lower) ||
            /what (are|were) (my|the|our) (action|task|todo)/.test(lower) ||
            /what (do i|should i|need to) do/.test(lower)) {
            return 'action_items';
        }

        // Summary patterns
        if (/\b(summar|overview|recap|highlights?|key points?)\b/.test(lower) ||
            /^(summarize|recap|give me a summary)/.test(lower)) {
            return 'summary';
        }

        return 'open_question';
    }

    /**
     * Detect if query is meeting-scoped or global
     */
    detectScope(query: string, currentMeetingId?: string): 'meeting' | 'global' {
        const lower = query.toLowerCase();

        // Meeting-scoped patterns
        const meetingPatterns = [
            'this meeting',
            'this call',
            'just now',
            'earlier',
            'they said',
            'he said',
            'she said',
            'did they',
            'did he',
            'did she',
            'what did'
        ];

        // Global patterns
        const globalPatterns = [
            'all meetings',
            'any meeting',
            'ever discuss',
            'find',
            'search',
            'when did we',
            'have we ever',
            'last time'
        ];

        // Check patterns
        for (const pattern of meetingPatterns) {
            if (lower.includes(pattern)) return 'meeting';
        }

        for (const pattern of globalPatterns) {
            if (lower.includes(pattern)) return 'global';
        }

        // Default based on context
        return currentMeetingId ? 'meeting' : 'global';
    }
}
