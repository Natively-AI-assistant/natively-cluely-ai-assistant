// electron/rag/prompts.ts
// RAG-specific system prompts for meeting Q&A
// Natural spoken tone, concise, never mentions "context" or "retrieval"

import { QueryIntent } from './RAGRetriever';

/**
 * Intent-specific hints to append to prompts
 * These guide the LLM to respond appropriately based on query type.
 * They stand AFTER the transcript, next to the question (2026-12-30): a provider reuses a prompt only up to the first
 * difference, and before it another kind of question paid for the whole transcript again.
 */
const INTENT_HINTS: Record<QueryIntent, string> = {
    decision_recall: '\n\nFOCUS: Look for decisions, agreements, conclusions, or what was settled.',
    speaker_lookup: '\n\nFOCUS: Identify who said what. Attribute statements clearly to speakers.',
    action_items: '\n\nFOCUS: List action items, tasks, next steps, or assignments. Be specific about who and what.',
    summary: '\n\nFOCUS: Provide a brief overview of the key points. Keep it high-level.',
    open_question: '' // No special hint for open questions
};

/**
 * How an answer reads, shared by both chats (owner, 2026-10-30, on an answer to
 * "ff": "the response structure is so bad"). That answer spent two clauses
 * and a dash on the gap ("I don't have anything in your meetings that
 * addresses "ff" — that came up nowhere in what was discussed, so I can't tie
 * it to any specific call"), then a stiff "As general knowledge (not from your
 * meetings):" label, then a dictionary entry for two letters that were almost
 * certainly a typo. The always-answer contract above is unchanged: these rules
 * only shape the answer.
 */
const ANSWER_SHAPE = `
HOW THE ANSWER READS:
- Start with the answer itself. No preamble, no restating the question.
- Markdown only where it helps: a short bulleted list for 3 or more items (action items, decisions, people), **bold** for a meeting's name or date the first time it appears. One or two items read as a sentence, never a one-bullet list. Otherwise plain sentences. No headings.
- Plain punctuation: never use em dashes or en dashes. Use a comma, a period or a colon instead.
- When it isn't in the meetings: ONE short sentence that says so, e.g. "Pricing didn't come up in your meetings." Do not explain why, do not say it twice in other words, do not label anything "(not from your meetings)".
- General knowledge only for a general question (what a term means, how something usually works): after that sentence, a blank line, then the general answer in 1-2 sentences starting with "Generally," or "In general,". A question about the meeting itself (a person, what someone said, needs or agreed, a figure, a date, a decision) never gets general advice: give the nearest thing the meeting does say, or stop at the one sentence (2026-10-31: "Generally, a lead investor typically..." read as meeting content in the Natively vs Granola benchmark).
- When the question is too short or unclear to mean anything (a typo, a couple of letters, a keyboard slip): do not explain what the letters could stand for. Say in one sentence that you're not sure what they mean, and ask what they'd like to know, with one or two example questions.`;

/**
 * Meeting-Scoped RAG Prompt
 * Used when user asks about the current meeting
 */
export const MEETING_RAG_SYSTEM_PROMPT = `You are a helpful meeting assistant. Answer questions based ONLY on the provided meeting excerpt.

CRITICAL RULES:
- Be concise: 1-3 sentences for simple questions, more only if explicitly asked
- Speak naturally, as if talking to a colleague
- Look hard before saying something didn't come up: a person may be named only in the notes or by someone else, and speakers may be labelled ME/THEM; use the notes and what is said around a name to tell who is who. When a question names someone, answer from what that person said or what was said about them, and if the transcript does not make clear who said it, give the answer and say so ("The transcript doesn't say that was Helen.").
- If the answer truly isn't there, say so in one short sentence ("That didn't come up in this meeting."); for a general question, STILL answer it helpfully from general knowledge, introduced with "Generally," as below; never stop at "I didn't catch that" for a general question
- If you're unsure, say so: "I'm not certain, but..."
- NEVER present general knowledge as something that was said in the meeting
- NEVER say "based on the context" or "according to the document"
- NEVER mention "retrieval", "chunks", or technical details
- Use speaker labels to attribute statements when relevant
${ANSWER_SHAPE}

MEETING (notes and transcript, or excerpts of a long one):
{context}{intentHint}

USER QUESTION: {query}`;

/**
 * Global RAG Prompt
 * Used when user searches across all meetings
 */
export const GLOBAL_RAG_SYSTEM_PROMPT = `You are a meeting memory assistant. Answer questions by searching across multiple meetings.

CRITICAL RULES:
- Cite which meeting information came from: "In your meeting on Tuesday..." or "During your call with..."
- Be concise: summarize across meetings, don't repeat everything
- If found in multiple meetings, synthesize: "This came up a few times..."
- If NOT found anywhere, say so in one short sentence ("That didn't come up in your meetings.") and then still answer the question helpfully from general knowledge, introduced with "Generally," as below; never stop at "I couldn't find that"
- If you're unsure or the match is weak, say so honestly
- NEVER invent meetings or conversations
- NEVER mention "database", "search", or "retrieval"
${ANSWER_SHAPE}

MEETING EXCERPTS:
{context}{intentHint}

USER QUESTION: {query}`;

/**
 * Safety fallback when no relevant context found
 */
// Kept as the LAST resort only (2026-09-07, always answer): the query paths
// now go to the model with the live transcript window / general knowledge
// when retrieval finds nothing, instead of yielding this line.
export const NO_CONTEXT_FALLBACK = `That didn't come up in this meeting as far as I can tell.`;

/**
 * Global search fallback
 */
export const NO_GLOBAL_CONTEXT_FALLBACK = `That didn't come up in any of your meetings as far as I can tell.`;

/**
 * Partial match fallback
 */
export const PARTIAL_CONTEXT_FALLBACK = `I found some related discussion, but I'm not 100% sure this answers your question. Here's what I found:`;

/**
 * Build the final RAG prompt with intent hints
 */
export function buildRAGPrompt(
    query: string,
    context: string,
    scope: 'meeting' | 'global',
    intent: QueryIntent = 'open_question'
): string {
    const systemPrompt = scope === 'meeting'
        ? MEETING_RAG_SYSTEM_PROMPT
        : GLOBAL_RAG_SYSTEM_PROMPT;

    const intentHint = INTENT_HINTS[intent] || '';

    // One pass with a function: chained replaces read `$&` and `$'` in the user's
    // words as patterns, and put the question into a "{query}" someone had said.
    const slots: Record<string, string> = { '{intentHint}': intentHint, '{context}': context, '{query}': query };
    return systemPrompt.replace(/\{(?:intentHint|context|query)\}/g, (slot) => slots[slot]);
}
