import * as crypto from 'crypto';
import { DatabaseManager } from '../db/DatabaseManager';
import { isRetrievalFixEnabled } from '../context-intelligence/contracts/retrieval-flags';
import { isProfileIntelligenceAllowed } from '../context-intelligence/policies/mode-policy-registry';
import type { EmbeddingPipeline } from '../rag/EmbeddingPipeline';
import { ModeContextRetriever, RETRY_ELIGIBLE_INDEX_STATUSES, type ModeRetrievalOptions, type RetrieveOptions } from './ModeContextRetriever';
import type { ModeRetrievedContext as HybridContext } from './modes/ModeHybridRetriever';
import type { AnswerType } from '../llm/AnswerPlanner';
import type { ActiveModeInfo } from '../llm/modeProfiles';
import { classifyCustomContext, selectCustomContextFactsForAnswer, selectCustomContextForAnswer } from '../llm/customContextClassifier';
import { registerUserInstructionProvider, USER_INSTRUCTIONS_MAX_CHARS } from '../llm/userInstructionContract';
import { diagLog } from '../llm/documentGroundedPrompt';
import { planBuiltinAdoption, BUILTIN_MODE_LABELS } from './builtinModes';
import {
    type ModeSourceContract,
    type ModeSourceOwner,
    CURRENT_MIGRATION_REVISION,
    CURRENT_SEED_REVISION,
    defaultSourceContractForNewMode,
    migrateSourceContractFromPrompt,
    parseModeSourceContract,
    serializeModeSourceContract,
    documentGroundedFromContract,
    strictDocumentGroundedFromContract,
    buildUserSelectedSourceContract,
} from './modeSourceContract';

/**
 * Drop sensitive (salary/pricing/strategy) chunks from a raw customContext blob
 * for a non-negotiation context. Used by the summary path so sensitive notes
 * don't end up in a stored meeting summary. Returns the original blob unchanged
 * when there is nothing sensitive.
 */
function dropSensitiveCustomContext(raw: string, answerType: AnswerType = 'general_meeting_answer'): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const classified = classifyCustomContext(trimmed);
    if (classified.sensitive.length === 0) return trimmed;
    return selectCustomContextForAnswer(classified, answerType).included.map(c => c.text).join('\n');
}
import {
    MODE_GENERAL_PROMPT,
    MODE_LOOKING_FOR_WORK_PROMPT,
    MODE_SALES_PROMPT,
    MODE_RECRUITING_PROMPT,
    MODE_TEAM_MEET_PROMPT,
    MODE_LECTURE_PROMPT,
    MODE_TECHNICAL_INTERVIEW_PROMPT,
    // Campaign-3 (2026-07-19): 8th built-in mode prompt.
    MODE_SEMINAR_PROMPT,
    MODE_CALL_CENTER_PROMPT,
    SHARED_MODE_PREFIX,
    SHARED_MODE_PREFIX_SHORT,
} from '../llm/prompts';

/**
 * OKF Profile Intelligence (migration v23): the reserved mode profile OKF packs
 * hang off. Never a user mode — filtered from getModes(), rejected by
 * setActiveMode. Kept in sync with ProfilePackBuilder.PROFILE_OKF_MODE_ID.
 */
export const PROFILE_OKF_RESERVED_MODE_ID = '__profile_okf__';

/**
 * Where the active-mode snapshot lives so that every inlined copy of this
 * module shares ONE cache. See ModesManager._cache for why that is required
 * rather than merely tidy. Exported so a test can assert the shared slot
 * exists — a per-instance regression would still pass any single-bundle test.
 */
export const ACTIVE_MODE_CACHE_KEY = '__nativelyActiveModeInfoCacheV1__';

/**
 * Pro modes are checked when an answer READS the active mode, not only when it
 * is switched on (modes:set-active). Before 2026-11-07 a Pro mode set while
 * licensed, or written straight into natively.db, kept shaping every answer
 * after the licence or trial ended. Only the 'general' template (General and
 * the user's own modes built from it) is free, the same line modes:set-active
 * draws. The check is injected (ipcHandlers wires proAccess.isProOrTrialActive)
 * so this module stays free of licence code; until it is wired nothing is
 * withheld. On globalThis because esbuild inlines this module into several
 * bundles (see _cache below). The stored choice is kept: Pro back, mode back.
 */
const PRO_ACCESS_KEY = '__nativelyModesProAccessV1__';
export function setModesProAccessCheck(check: (() => boolean) | null): void {
    (globalThis as unknown as Record<string, unknown>)[PRO_ACCESS_KEY] = check;
}
export function modeNeedsPro(mode: Pick<Mode, 'templateType'> | null | undefined): boolean {
    return !!mode && mode.templateType !== 'general';
}
/** True when this mode needs Pro and the user has neither Pro nor a trial. */
export function modeLockedWithoutPro(mode: Pick<Mode, 'templateType'> | null | undefined): boolean {
    if (!modeNeedsPro(mode)) return false;
    const check = (globalThis as unknown as Record<string, unknown>)[PRO_ACCESS_KEY] as (() => boolean) | null | undefined;
    if (typeof check !== 'function') return false;
    try {
        return check() !== true;
    } catch {
        return true;
    }
}

export type ModeTemplateType =
    | 'general'
    | 'looking-for-work'
    | 'sales'
    | 'recruiting'
    | 'team-meet'
    | 'lecture'
    | 'technical-interview'
    // Campaign-3 (fix/answer-policy-engine, 2026-07-19): 8th built-in mode.
    // Strict: evidence required, off-document Qs answered general-labeled
    // with a visible "not from your reference files" preamble.
    | 'seminar'
    // 9th built-in (2026-08-23, user request): support/call-center calls.
    // Closest prior template was Sales, which frames everything as pipeline
    // (pain points / buying signals) — support calls need issue -> resolution
    // -> escalation framing instead.
    | 'call-center';

export interface Mode {
    id: string;
    name: string;
    templateType: ModeTemplateType;
    customContext: string;
    isActive: boolean;
    createdAt: string;
    /**
     * An app DEFAULT (migration v26, 2026-08-09). Its `templateType` is FIXED —
     * everything else (name, custom context, reference files, Answer policy)
     * stays editable. Locking the template is what stops a mode being named one
     * thing and behaving as another; locking more would remove choices users
     * have already made.
     */
    isBuiltin: boolean;
    /**
     * Persisted, explicit, typed source policy (real-custom-mode-repair,
     * 2026-07-11). `null` for a mode that has never been migrated/set — callers
     * should treat null as "not yet resolved" and call
     * ModesManager.getOrMigrateSourceContract(id) rather than assume a default.
     */
    sourceContract: ModeSourceContract | null;
}

export interface ModeReferenceFile {
    id: string;
    modeId: string;
    fileName: string;
    content: string;
    createdAt: string;
    /** Real page count reported by the PDF parser (pdf-parse@2.x `data.total`).
     *  Only set for `.pdf` uploads; undefined for txt/md/docx. */
    pageCount?: number;
    /** Number of pages from which text was actually extracted (a subset of
     *  `pageCount` when some pages are image-only / blank). Only set for PDFs. */
    extractedPageCount?: number;
}

export interface ModeNoteSection {
    id: string;
    modeId: string;
    title: string;
    description: string;
    sortOrder: number;
    createdAt: string;
    /** AI-compiled extraction instruction for this section (cached). Empty = use title+description. */
    compiledPrompt?: string;
}

export const MODE_TEMPLATES: Array<{
    type: ModeTemplateType;
    label: string;
    description: string;
}> = [
    { type: 'general',              label: 'General',              description: 'Universal adaptive copilot for any meeting or conversation.' },
    { type: 'sales',                label: 'Sales',                description: 'Close deals with strategic discovery and objection handling.' },
    { type: 'recruiting',           label: 'Recruiting',           description: 'Evaluate candidates with structured interview insights.' },
    { type: 'team-meet',            label: 'Team Meet',            description: 'Track action items and key decisions from meetings.' },
    { type: 'looking-for-work',     label: 'Looking for work',     description: 'Answer interview questions with confidence and clarity.' },
    { type: 'technical-interview',  label: 'Technical Interview',  description: 'Whiteboard-style coding and system design support.' },
    { type: 'lecture',              label: 'Lecture',              description: 'Capture key concepts and content from lectures.' },
    // Campaign-3 (2026-07-19, fix/answer-policy-engine): 8th built-in mode.
    // "Seminar Mode" — strict file-grounded Q&A for presentations, thesis
    // defenses, paper walkthroughs. Off-document questions are answered
    // general-labeled with a visible "not from your reference files" preamble
    // (NEVER a refusal — even strict profiles answer; they just label honestly).
    { type: 'seminar',              label: 'Seminar',              description: 'Strict file-grounded Q&A: answer from your reference files; off-file questions get a visible "general knowledge" label, never a refusal.' },
    // 9th built-in (2026-08-23): support / call-center calls — issue ->
    // resolution -> escalation framing (Sales was the closest template and it
    // frames everything as pipeline, which support notes must not).
    { type: 'call-center',          label: 'Call Center',          description: 'Support-call notes: customer issue, questions asked, resolution given, and escalations.' },
];

// Default note sections seeded when a mode is created from a template
export const TEMPLATE_NOTE_SECTIONS: Record<ModeTemplateType, Array<{ title: string; description: string }>> = {
    general: [
        { title: 'What changed', description: 'Concrete outcomes, updates, or shifts from the meeting — not generic discussion.' },
        { title: 'Decisions', description: 'Confirmed decisions only. Do not include options that were merely discussed.' },
        { title: 'Action items', description: 'Follow-ups with owner/deadline when present. Mark unknown owner/deadline as absent.' },
        { title: 'Open questions', description: 'Questions that remain unresolved, deferred, or need follow-up.' },
        { title: 'Risks / blockers', description: 'Blockers, dependencies, privacy concerns, timeline risks, or unresolved constraints.' },
        { title: 'Notes', description: 'Useful supporting context that does not fit a stronger outcome section.' },
    ],
    'team-meet': [
        { title: 'Progress since last sync', description: 'Team member progress, shipped work, changed status, and notable updates.' },
        { title: 'Decisions', description: 'Decisions and agreements reached by the team.' },
        { title: 'Owners and next steps', description: 'Concrete next steps, owners, dependencies, and deadlines if stated.' },
        { title: 'Blockers', description: 'Anything blocked, delayed, at risk, or requiring escalation.' },
        { title: 'Dependencies', description: 'Cross-team handoffs, external dependencies, or sequencing constraints.' },
        { title: 'Follow-up needed', description: 'Follow-ups that should happen after the meeting even if not assigned.' },
    ],
    sales: [
        { title: 'Account context', description: 'Company, stakeholders, use case, team size, current workflow, and business context.' },
        { title: 'Pain points', description: 'Customer pain, needs, current gaps, and why the problem matters.' },
        { title: 'Buying signals', description: 'Positive intent, urgency, evaluation signals, pilot/trial interest, or expansion signals.' },
        { title: 'Objections', description: 'Concerns about price, competitors, timing, security, procurement, or fit.' },
        { title: 'Budget / timeline / authority', description: 'Budget, approval process, economic buyer, timeline, procurement, or decision criteria.' },
        { title: 'Next steps', description: 'Specific sales follow-ups, owners, deadlines, and promised materials.' },
        { title: 'Follow-up email', description: 'Facts that should be included in a concise customer follow-up email.' },
    ],
    recruiting: [
        { title: 'Candidate profile', description: 'Candidate background, experience, current role, motivations, and logistics.' },
        { title: 'Role fit', description: 'Evidence for or against fit with the role, team, and level.' },
        { title: 'Strengths', description: 'Concrete strengths shown in answers or experience.' },
        { title: 'Concerns', description: 'Risks, gaps, inconsistencies, or follow-up areas.' },
        { title: 'Compensation / logistics', description: 'Compensation, notice period, availability, location, visa, timeline, or constraints.' },
        { title: 'Next steps', description: 'Recruiting follow-ups, owners, deadlines, next interview stage, or materials.' },
        { title: 'Follow-up draft', description: 'Information that should appear in the recruiter or candidate follow-up.' },
    ],
    'technical-interview': [
        { title: 'Problem discussed', description: 'Problem statement, constraints, clarifications, and target outcome.' },
        { title: 'Approach', description: 'Candidate approach, algorithm, system design, alternatives, and tradeoffs.' },
        { title: 'Correctness', description: 'Correctness reasoning, edge cases, bugs found, or unresolved correctness issues.' },
        { title: 'Complexity', description: 'Time/space complexity, scaling assumptions, and performance tradeoffs.' },
        { title: 'Code quality', description: 'Implementation quality, readability, structure, testing, and maintainability.' },
        { title: 'Communication', description: 'How clearly the candidate explained reasoning and handled feedback.' },
        { title: 'Strengths', description: 'Concrete positive signals from the interview.' },
        { title: 'Weaknesses', description: 'Concrete gaps, missed cases, or areas to improve.' },
        { title: 'Hiring signal', description: 'Overall hire/no-hire signal and evidence; avoid inventing a final decision.' },
        { title: 'Follow-up', description: 'Next steps, additional questions, take-home, or interviewer follow-up.' },
    ],
    lecture: [
        { title: 'Core concepts', description: 'Main concepts, frameworks, and claims from the lecture.' },
        { title: 'Definitions', description: 'Terms, definitions, formulas, and distinctions introduced.' },
        { title: 'Examples', description: 'Concrete examples, analogies, demonstrations, or case studies.' },
        { title: 'Formulas / steps', description: 'Procedures, equations, workflows, or step-by-step methods.' },
        { title: 'Things to memorize', description: 'Facts, definitions, formulas, or lists that should be memorized.' },
        { title: 'Confusing points', description: 'Ambiguous or confusing ideas that need review.' },
        { title: 'Questions to review', description: 'Open questions, exam prep prompts, or self-study questions.' },
        { title: 'Study summary', description: 'Concise study-focused recap of what matters most.' },
    ],
    'looking-for-work': [
        { title: 'Opportunity summary', description: 'Company, role, team, interview stage, and opportunity context.' },
        { title: 'Company / role details', description: 'Role responsibilities, compensation, logistics, process, and requirements.' },
        { title: 'Fit signals', description: 'Evidence that my experience or preferences fit the opportunity.' },
        { title: 'Concerns', description: 'Risks, gaps, objections, or areas to prepare for.' },
        { title: 'Referral / follow-up', description: 'Referral requests, thank-you notes, materials to send, or networking follow-up.' },
        { title: 'Next steps', description: 'Concrete next steps, owners, dates, and preparation items.' },
    ],
    // Campaign-3 (2026-07-19): 8th built-in mode — file-grounded Q&A.
    seminar: [
        { title: 'Question', description: 'Each question the audience or panel asked, one bullet per question (verbatim or closely paraphrased).' },
        { title: 'Answer from your files', description: 'For each question, the answer grounded in your reference files / slides / paper, one bullet per question. Direct quote or close paraphrase.' },
        { title: 'Source', description: 'Which file + section each answer came from. Cite the filename and section/heading.' },
        { title: 'If not in your files', description: 'For each question your files did not cover, a short, labeled "not from your reference files" note from general knowledge — never fabricated as if from the files.' },
        { title: 'Follow-up you might be asked', description: 'Likely follow-up questions on the same topic the audience or panel could ask next.' },
    ],
    'call-center': [
        { title: 'Customer issue', description: 'The problem the customer called about, in their own terms — symptoms, product area, and impact.' },
        { title: 'Customer context', description: 'Account, plan, environment, versions, prior tickets, and anything identifying the setup.' },
        { title: 'Questions asked', description: 'Questions the customer asked, including ones answered and ones deferred.' },
        { title: 'Troubleshooting done', description: 'Steps attempted during the call and their results, in order.' },
        { title: 'Resolution', description: 'What was resolved on the call and how; state plainly if the issue remains open.' },
        { title: 'Escalation needed', description: 'Anything requiring escalation, a specialist, engineering, or a callback — with urgency if stated.' },
        { title: 'Follow-up promised', description: 'Commitments made to the customer: callbacks, emails, refunds, timelines.' },
    ],
};

// Campaign-3 (2026-07-19): exported (was `const`) so tests + future UI
// debugging can verify which prompt each templateType resolves to.
export const TEMPLATE_SYSTEM_PROMPTS: Record<ModeTemplateType, string> = {
    // General = universal adaptive copilot (own prompt, not technical interview)
    general: MODE_GENERAL_PROMPT,
    'technical-interview': MODE_TECHNICAL_INTERVIEW_PROMPT,

    'looking-for-work': MODE_LOOKING_FOR_WORK_PROMPT,
    sales: MODE_SALES_PROMPT,
    recruiting: MODE_RECRUITING_PROMPT,
    'team-meet': MODE_TEAM_MEET_PROMPT,
    lecture: MODE_LECTURE_PROMPT,
    // Campaign-3 (2026-07-19): 8th built-in mode — file-grounded Q&A.
    seminar: MODE_SEMINAR_PROMPT,
    // 9th built-in (2026-08-23): support / call-center.
    'call-center': MODE_CALL_CENTER_PROMPT,
};

// Startup invariant: every MODE_*_PROMPT must begin with one of the two shared
// prefixes so getActiveModeSystemPromptSuffix() can strip duplicated tokens.
// If a future template diverges, we silently regress to shipping ~1.6K duplicate
// tokens per request. Warn loudly here instead so the regression is caught at
// app launch, not by a prod cost spike.
for (const [templateType, prompt] of Object.entries(TEMPLATE_SYSTEM_PROMPTS)) {
    if (!prompt.startsWith(SHARED_MODE_PREFIX) && !prompt.startsWith(SHARED_MODE_PREFIX_SHORT)) {
        console.warn(
            `[ModesManager] WARN: MODE template '${templateType}' does not start with ` +
            `SHARED_MODE_PREFIX or SHARED_MODE_PREFIX_SHORT. Token deduplication will fall ` +
            `back to sending the full template — duplicate-token regression. See prompts.ts.`
        );
    }
}

export function encodeModeContextPayload(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

// OKF Phase 7: reference-file content length threshold above which
// KnowledgeManager.generateForFile (deterministic extraction) is routed
// through KnowledgeIndexQueue's background path instead of running
// synchronously inline with addReferenceFile. 300k chars ≈ 150-200 pages of
// dense text — well above the 66-page/128k-char benchmark thesis this
// feature was tuned against (which stays comfortably on the synchronous
// path, preserving existing test/smoke-script assumptions that the pack is
// queryable immediately after addReferenceFile returns).
const OKF_BACKGROUND_INDEX_THRESHOLD_CHARS = 300_000;

const DOCUMENT_SOURCE_RE = /\b(uploaded|attached|provided|reference|source material|course material|seminar material|lecture material|presentation|slides?|deck|papers?|pdfs?|files?|documents?|docs?|notes?|attached material|uploaded content|provided material)\b/i;
// Broadened 2026-07-05 (code-review audit) after confirming false negatives on
// realistic, clearly-grounded user phrasings: "Please only answer based on the
// PDF I uploaded" (based-on...I-uploaded word order), "Stick strictly to the
// material in the file" ("stick to" not immediately adjacent to "the X"),
// "Only reference what is in the notes, do not add anything not written there"
// (no exact-phrase match), "always check the file first before answering" (a
// very common plain-English grounding instruction with no prior alternative
// at all). Each addition below is anchored to an explicit source noun so it
// still requires unambiguous document-grounding intent, not just any
// restrictive-sounding sentence.
const DOCUMENT_CONSTRAINT_RE = /\b(source[-\s]?of[-\s]?truth|from the files?|from the documents?|from the uploaded|answer(?:s|ing)?\s+from\s+(?:the\s+)?(?:uploaded|attached|provided|reference|files?|documents?)|based on (?:uploaded|provided|attached|the\s+(?:uploaded|attached|provided|reference)|my\s+(?:uploaded|attached|provided|reference|files?|documents?|docs?|notes?|papers?|slides?|presentation))|based on the [a-z]+ i(?:'ve| have)?\s+(?:uploaded|attached|provided|shared|given)|use only|only use|only reference|only rely|rely only|use\s+the\s+(?:uploaded|attached|provided|reference|files?|documents?|docs?|notes?|papers?|slides?|presentation)|(?:stick to|restrict to|limit to|draw from)(?:\s+\w+){0,2}\s+(?:the\s+)?(?:uploaded|attached|provided|reference|files?|documents?|docs?|notes?|papers?|slides?|presentation|material)|(?:material|content|info(?:rmation)?)\s+in\s+the\s+(?:file|document|pdf|notes?|slides?|presentation)|do not use knowledge outside|(?:don['’]?t|do not)\s+(?:use|rely on|draw on|add)\s+(?:anything\s+)?(?:outside|beyond|other than|not\s+(?:written|mentioned|present|found)\s+(?:there|in))|ground(?:ed)? (?:your )?answers? in|ground(?:ed)? in|(?:check|read|refer to|consult|verify|look at)\s+the\s+(?:file|document|pdf|notes?|slides?|presentation|material)\s+(?:first|before))\b/i;

export interface ActiveModeDocumentGroundingInfo {
    isCustom: boolean;
    hasReferenceFiles: boolean;
    documentGrounded: boolean;
    /**
     * Authoritative runtime guard for user-created custom modes whose own prompt
     * makes uploaded/reference files the source of truth. This is intentionally
     * stricter than `documentGrounded` so callers can key source precedence and
     * profile suppression off one flag instead of re-deriving the four conditions.
     */
    documentGroundedCustomModeActive: boolean;
    /**
     * EXPLICIT strictness only (Defect C fix, 2026-08-01).
     *
     * `documentGroundedCustomModeActive` does double duty at ~65 call sites:
     * source ISOLATION (keep Hindsight/OKF/profile out of document modes — the
     * 2026-07-15 fix, correct even for a fresh default mode) and STRICT
     * knowledge suppression (disable the generic bypass, force retrieval,
     * block general-knowledge fallback). The template seed gives EVERY
     * non-interview mode `reference_files_primary`, so a stock Team Meet or
     * Lecture session — zero files, zero custom prompt — was logging
     * "Generic bypass disabled: document-grounded custom mode active" and
     * running the strict pipeline.
     *
     * This flag is TRUE only when strictness was actually chosen:
     *   - the contract authority is `reference_files_only` (only reachable by
     *     explicit selection or prompt migration, never by template seed), or
     *   - a reference-files-first authority whose contract origin is NOT the
     *     template default, with at least one real reference file attached.
     * Attaching a file to a default mode does not flip it; changing a policy
     * does. Knowledge-suppression call sites read THIS; isolation call sites
     * keep the broad flag.
     */
    strictDocumentGroundedActive: boolean;
    modeId?: string;
    modeName?: string;
    hasCustomPrompt: boolean;
    /** The mode's persisted, explicit source policy (real-custom-mode-repair). */
    sourceContract: ModeSourceContract;
}

export function isCustomMode(mode: Pick<Mode, 'templateType' | 'name'> | null | undefined): boolean {
    return !!mode && mode.templateType === 'general' && mode.name !== 'General';
}

export function detectCustomModeDocumentGrounding(customPrompt: string): boolean {
    const prompt = customPrompt || '';
    return DOCUMENT_SOURCE_RE.test(prompt) && DOCUMENT_CONSTRAINT_RE.test(prompt);
}

function rowToMode(row: any): Mode {
    return {
        id: row.id,
        name: row.name,
        templateType: row.template_type as ModeTemplateType,
        customContext: row.custom_context ?? '',
        isActive: row.is_active === 1,
        createdAt: row.created_at,
        isBuiltin: row.is_builtin === 1,
        sourceContract: parseModeSourceContract(row.source_contract_json),
    };
}

function rowToFile(row: any): ModeReferenceFile {
    return {
        id: row.id,
        modeId: row.mode_id,
        fileName: row.file_name,
        content: row.content ?? '',
        createdAt: row.created_at,
        // Round-trip PDF page counts (DB stores snake_case columns; the
        // 2026-06-27 v18→v19 migration adds these columns and the
        // IPC handler fills them in for .pdf uploads only).
        pageCount: typeof row.page_count === 'number' ? row.page_count : undefined,
        extractedPageCount: typeof row.extracted_page_count === 'number' ? row.extracted_page_count : undefined,
    };
}

function rowToSection(row: any): ModeNoteSection {
    return {
        id: row.id,
        modeId: row.mode_id,
        title: row.title,
        description: row.description ?? '',
        sortOrder: row.sort_order ?? 0,
        createdAt: row.created_at,
        compiledPrompt: row.compiled_prompt || undefined,
    };
}

/** One background re-index step, in the shape of the 'mode-file-index-status' push. */
export interface ReferenceIndexStatusEvent {
    modeId: string;
    fileId: string;
    phase: 'indexing' | 'done';
}

/**
 * setting_changed for the active mode (telemetry/settingsWindowsShortcuts.ts).
 * Loaded on first use; a load that fails changes nothing here.
 */
let modeTelemetryModule: typeof import('./telemetry/settingsWindowsShortcuts') | null | undefined;
function modeTelemetry(): typeof import('./telemetry/settingsWindowsShortcuts') | null {
    if (modeTelemetryModule !== undefined) return modeTelemetryModule;
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        modeTelemetryModule = require('./telemetry/settingsWindowsShortcuts');
    } catch {
        modeTelemetryModule = null;
    }
    return modeTelemetryModule ?? null;
}

export class ModesManager {
    private static instance: ModesManager;
    private readonly modeContextRetriever = new ModeContextRetriever();
    /** Normalized [0,1] top-score confidence from the most recent
     *  buildRetrievedActiveModeContextBlock call. Read by the doc-grounded
     *  false-refusal gate. See getLastRetrievalConfidence. */
    private lastRetrievalConfidence = 0;

    private constructor() {}

    public static getInstance(): ModesManager {
        if (!ModesManager.instance) {
            ModesManager.instance = new ModesManager();
            // The coding-format resolver asks the OWNER for the mode's
            // instruction text instead of ten call sites each threading it
            // (userInstructionContract.ts). Registered here — the single
            // construction point — so it exists before any turn can run. The
            // text is the coding-scoped view: what a coding turn is actually
            // given is what may define that turn's format.
            const instance = ModesManager.instance;
            registerUserInstructionProvider((pinnedModeId) =>
                instance.getScopedInstructionText('dsa_question_answer', pinnedModeId));
            // The visual resolver asks which built-in mode a turn runs in (it
            // decides whether a task that merely implies a chart or a diagram
            // gets one). Answered from the mode's TEMPLATE, never its name.
            try {
                const { registerVisualModeProvider, visualModeOf } = require('../llm/diagramPromptSignals') as typeof import('../llm/diagramPromptSignals');
                registerVisualModeProvider((pinnedModeId) => visualModeOf(instance.resolveMode(pinnedModeId)));
            } catch { /* visuals then stay explicit-only; never blocks startup */ }
            // Establish the app defaults ONCE, here rather than at a startup
            // hook: the database opens lazily, and every entry point that can
            // read a mode goes through this accessor. Doing it anywhere else
            // risks a caller observing modes before they exist. Guarded so a
            // re-entrant getInstance() during seeding cannot recurse.
        }
        // Retried on a LATER getInstance() when a previous run was incomplete —
        // a partial seed used to persist for the whole session because the latch
        // was set before the work. Bounded so a permanently broken database
        // cannot spin on every accessor call.
        if (!ModesManager.builtinsEnsured && ModesManager.builtinAttempts < ModesManager.MAX_BUILTIN_ATTEMPTS) {
            ModesManager.builtinAttempts += 1;
            // Latch BEFORE the call so a re-entrant getInstance() cannot recurse;
            // unlatch only if the run reported itself incomplete.
            ModesManager.builtinsEnsured = true;
            if (!ModesManager.instance.ensureBuiltinModes()) ModesManager.builtinsEnsured = false;
        }
        return ModesManager.instance;
    }
    private static builtinsEnsured = false;
    private static builtinAttempts = 0;
    private static readonly MAX_BUILTIN_ATTEMPTS = 3;

    // ── Modes ─────────────────────────────────────────────────────

    public getModes(): Mode[] {
        const modes = DatabaseManager.getInstance().getModes()
            // OKF Profile Intelligence (2026-07-02): the '__profile_okf__' reserved
            // mode (template_type '__reserved__', migration v23) exists ONLY to
            // satisfy the knowledge_packs.mode_id NOT NULL + FK constraint for profile
            // OKF packs. It is not a user-facing mode and must never appear in the
            // mode list, be pinnable/activatable, or be matched by document-grounded
            // retrieval's getPacksByModeId — filter it out at the single read choke
            // point so every downstream consumer (UI list, resolveMode, retrieval)
            // is transparently protected.
            .filter((row: any) => row.template_type !== '__reserved__')
            .map(rowToMode);

        // Always enforce 'general' at the very top of the list.
        // L1: id is the secondary sort key for stable ordering when two modes
        // share createdAt to the millisecond.
        modes.sort((a, b) => {
            if (a.templateType === 'general') return -1;
            if (b.templateType === 'general') return 1;
            const ta = new Date(a.createdAt).getTime();
            const tb = new Date(b.createdAt).getTime();
            if (ta !== tb) return ta - tb;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        return modes;
    }

    // Seed the un-deletable General mode once at app init. Idempotent.
    public ensureSeeded(): void {
        const modes = DatabaseManager.getInstance().getModes().map(rowToMode);
        if (!modes.some(m => m.templateType === 'general')) {
            this.createMode({ name: 'General', templateType: 'general' });
        }
    }

    public getActiveMode(): Mode | null {
        const row = DatabaseManager.getInstance().getActiveMode();
        if (!row) return null;
        const mode = rowToMode(row);
        // Without Pro or a trial a Pro mode answers as General (no mode).
        return modeLockedWithoutPro(mode) ? null : mode;
    }

    /** The stored active mode with no Pro check. Only for standing it down. */
    public getStoredActiveMode(): Mode | null {
        const row = DatabaseManager.getInstance().getActiveMode();
        return row ? rowToMode(row) : null;
    }

    // ── Pinned-mode resolution (audit finding #6) ─────────────────
    // The live answer path captures the active mode ONCE at t0 (the
    // WhatToAnswerRequestSnapshot) and the prompt builders below take an
    // optional `pinnedModeId` so they read the SAME mode the answer contract was
    // planned from — even if `modes:set-active` flips the active mode while the
    // request is parked at an await. When no id is pinned (every existing
    // caller) this returns the live active mode, so behavior is unchanged.
    private resolveMode(pinnedModeId?: string): Mode | null {
        if (pinnedModeId) {
            const pinned = this.getModes().find(m => m.id === pinnedModeId);
            // Fall back to the active mode only if the pinned mode was deleted
            // mid-request (rare); otherwise the pinned mode wins.
            if (pinned) return modeLockedWithoutPro(pinned) ? null : pinned;
        }
        return this.getActiveMode();
    }

    // ── Active-mode info cache (PI v3, W1) ────────────────────────
    // The live answer path consults the active mode on EVERY turn (routing
    // prior, pinned instructions, retrieval). The mode itself changes only via
    // setActiveMode/updateMode/deleteMode, so a tiny invalidate-on-write cache
    // removes the per-question SQLite read.
    //
    // The cache is stored on globalThis, NOT on the instance, and that is
    // load-bearing rather than defensive.
    //
    // esbuild inlines this module into every main-process entry bundle that
    // imports it — 14 dist files, including ipcHandlers, IntelligenceEngine and
    // IntelligenceManager. Each inlined copy is its own module scope with its
    // own `ModesManager.instance`, so `getInstance()` returns a DIFFERENT
    // object per bundle. The RUNNING app loads only main.js (everything inlined
    // once), but every harness/eval/test process that requires two or more
    // dist-electron bundles into one heap gets split singletons — and those
    // runtimes are where this repo's benchmark numbers come from. With the
    // cache on the instance, a `setActiveMode` through one copy left every
    // other copy's snapshot stale for the life of the process, and
    // `getReferenceFiles(modeInfo.id)` keys the whole retrieval set off that
    // snapshot. Cross-mode source isolation is exactly what this system exists
    // to guarantee, so the cache lives where every copy can see it: globalThis
    // is per-PROCESS however many times the module is inlined.
    //
    // (The 2026-07-31 LIVE contamination incident had a different, single-
    // process mechanism — a renderer optimistic-update bug on `pro_required`
    // rejection, plus a raw db.setActiveMode bypass in the license-loss path;
    // both fixed the same day. This slot keeps the harness runtimes truthful
    // and makes the class impossible if multi-bundle loading ever arrives.)
    private static get _cache(): { info: ActiveModeInfo | null; valid: boolean; filledLocked?: boolean } {
        const g = globalThis as unknown as Record<string, unknown>;
        let store = g[ACTIVE_MODE_CACHE_KEY] as { info: ActiveModeInfo | null; valid: boolean; filledLocked?: boolean } | undefined;
        if (!store) {
            store = { info: null, valid: false };
            g[ACTIVE_MODE_CACHE_KEY] = store;
        }
        return store;
    }

    private invalidateActiveModeCache(): void {
        const store = ModesManager._cache;
        store.info = null;
        store.valid = false;
    }

    /**
     * The slice of the active mode the answer planner needs, cached. A mode is
     * "custom" when the user built it from the blank template ('general'
     * templateType but not the seeded General mode) — its name/content are
     * user-authored and surfaced to prompt builders.
     */
    public getActiveModeInfo(): ActiveModeInfo | null {
        const store = ModesManager._cache;
        // The cache holds the stored mode; Pro is asked on every read. Filled while
        // locked, its grounding was read without the mode: refilled once Pro is back.
        if (store.valid && store.filledLocked && !modeLockedWithoutPro(store.info)) store.valid = false;
        if (store.valid) return modeLockedWithoutPro(store.info) ? null : store.info;
        const mode = this.getStoredActiveMode();
        store.filledLocked = modeLockedWithoutPro(mode);
        if (mode) {
            const grounding = this.getActiveModeDocumentGroundingInfo(mode.id);
            store.info = {
                id: mode.id,
                templateType: mode.templateType,
                name: mode.name,
                isCustom: isCustomMode(mode),
                hasReferenceFiles: grounding.hasReferenceFiles,
                hasCustomPrompt: grounding.hasCustomPrompt,
                documentGrounded: grounding.documentGrounded,
                documentGroundedCustomModeActive: grounding.documentGroundedCustomModeActive,
                strictDocumentGroundedActive: grounding.strictDocumentGroundedActive,
                sourceContract: grounding.sourceContract,
            };
        } else {
            store.info = null;
        }
        store.valid = true;
        return modeLockedWithoutPro(store.info) ? null : store.info;
    }

    // Modes where the premium knowledge intercept (negotiation coaching, intro
    // shortcut, premium-flavored systemPromptInjection/contextBlock) is OUT OF
    // SCOPE and would replace the user's expected answer with off-topic content.
    // Technical interviews are coding/system-design only; team meetings and
    // lectures have no candidate/interview scope. Issue #272: technical-
    // interview users were getting one-line salary coaching cards instead of
    // technical answers because the premium tracker fires on any interviewer
    // utterance regardless of the active mode. The fix also closes two sibling
    // vectors of the same bug class — the intro-question shortcut and the
    // premium prompt/context injection — by gating the whole intercept here.
    private static readonly PREMIUM_INTERCEPT_INCOMPATIBLE_TEMPLATES: ReadonlySet<ModeTemplateType> = new Set([
        'technical-interview',
        'team-meet',
        'lecture',
        'seminar',
        // Support calls are not salary negotiations (2026-08-23).
        'call-center',
    ]);

    /**
     * May this turn see Profile Intelligence (the user's résumé + target JD)?
     *
     * The legacy/fallback answer paths' view of the ONE eligibility rule in
     * mode-policy-registry (`isProfileIntelligenceAllowed`): true only when the
     * mode's TEMPLATE opts into profile hydration (looking-for-work,
     * technical-interview, and custom modes built from them). No active mode →
     * false. `pinnedModeId` reads the mode the request was planned against,
     * exactly like the other pinned readers here.
     */
    public isProfileIntelligenceAllowedForMode(pinnedModeId?: string): boolean {
        const mode = this.resolveMode(pinnedModeId);
        return isProfileIntelligenceAllowed(mode?.templateType ?? null);
    }

    /**
     * True when the premium knowledge intercept (negotiation coaching, intro
     * shortcut, premium system-prompt/context injection) is contextually
     * appropriate for the active mode.
     *
     * Everything the intercept injects is built from the résumé and JD, so it
     * is first bounded by Profile Intelligence eligibility (2026-09-30): no
     * active mode, General, Sales, Recruiting and every other mode without
     * profile hydration are now OUT. This was a blocklist that defaulted open,
     * which is how a General mode, a phone chat with no mode selected and the
     * follow-up email received the candidate persona. Within the eligible
     * modes the blocklist still removes technical-interview, whose answers are
     * coding/system design (issue #272).
     */
    public isPremiumKnowledgeInterceptAllowed(): boolean {
        const mode = this.getActiveMode();
        if (!isProfileIntelligenceAllowed(mode?.templateType ?? null)) return false;
        return !ModesManager.PREMIUM_INTERCEPT_INCOMPATIBLE_TEMPLATES.has(mode!.templateType);
    }

    /**
     * Is this a template the app actually ships?
     *
     * Derived from MODE_TEMPLATES so the list cannot drift from the one the UI
     * offers. Added 2026-08-09: `template_type` was persisted unvalidated, so an
     * unrecognised value only surfaced at READ time as a silent fallback to
     * `general` — the one mode with no profile sources. Rejecting on WRITE keeps
     * the bad value out of the row in the first place.
     */
    public static isKnownTemplateType(v: unknown): v is ModeTemplateType {
        return typeof v === 'string' && MODE_TEMPLATES.some((t) => t.type === v);
    }

    /**
     * Establish the app's DEFAULT modes, once (migration v26, 2026-08-09).
     *
     * Adoption reclassifies user data, so the decision lives in
     * services/builtinModes.ts as a pure, tested function and this method only
     * APPLIES it. Seeding goes through createMode so a seeded default gets the
     * same note sections and source contract any mode would.
     *
     * Idempotent and non-destructive: nothing is renamed, retyped or deleted.
     * A row is only ever marked, and only when its name is already exactly the
     * canonical label for its own template.
     */
    public ensureBuiltinModes(): boolean {
        let complete = true;
        try {
            const db = DatabaseManager.getInstance();
            const rows = db.getModes().map((r: any) => ({
                id: r.id,
                name: r.name,
                templateType: r.template_type,
                createdAt: r.created_at,
                isBuiltin: r.is_builtin === 1,
            }));
            const plan = planBuiltinAdoption(rows);

            // Ambiguity is the one thing adoption can get wrong (see AdoptionPlan
            // .ambiguous). No provenance column exists to break the tie, so it is
            // LOGGED rather than guessed at — a wrong pick stays diagnosable.
            for (const a of plan.ambiguous) {
                console.warn(`[ModesManager] ${a.templateType}: ${a.skipped.length + 1} rows qualified as the `
                    + `built-in; adopted the oldest (${a.chosen}), left custom: ${a.skipped.join(', ')}. `
                    + `If the wrong one was adopted, duplicate it as a custom mode to change its template.`);
            }

            for (const id of plan.adopt) {
                // Per-row, so one bad write cannot cost the rest of the adoption.
                try { db.setModeBuiltin(id, true); } catch (e) {
                    complete = false;
                    console.error(`[ModesManager] adopt ${id} failed:`, e);
                }
            }

            for (const t of plan.seed) {
                // Per-seed for the same reason. A disk error on one template used
                // to abort every remaining one and leave the session with a
                // partial set until the next launch.
                try {
                    const created = this.createMode({ name: BUILTIN_MODE_LABELS[t], templateType: t });
                    db.setModeBuiltin(created.id, true);
                } catch (e) {
                    complete = false;
                    console.error(`[ModesManager] seed ${t} failed:`, e);
                }
            }

            if (plan.adopt.length || plan.seed.length) {
                console.log(`[ModesManager] built-ins established: adopted ${plan.adopt.length}, `
                    + `seeded ${plan.seed.length}${plan.seed.length ? ` (${plan.seed.join(', ')})` : ''}`
                    + `${complete ? '' : ' — INCOMPLETE, will retry'}`);
                this.invalidateActiveModeCache();
            }
        } catch (e) {
            // Never fatal: a failure here leaves every mode custom, which is the
            // pre-v26 behaviour, not a broken app.
            complete = false;
            console.error('[ModesManager] ensureBuiltinModes failed:', e);
        }
        return complete;
    }

    /** Test seam: clear the once-per-process latch so a run can be repeated. */
    public static _resetBuiltinLatchForTest(): void {
        ModesManager.builtinsEnsured = false;
        ModesManager.builtinAttempts = 0;
    }



    public createMode(params: { name: string; templateType: ModeTemplateType }): Mode {
        if (!ModesManager.isKnownTemplateType(params.templateType)) {
            throw new Error(`createMode: unknown templateType ${JSON.stringify(params.templateType)}`);
        }
        const id = `mode_${crypto.randomUUID()}`;
        const initialContract = defaultSourceContractForNewMode(params.templateType);
        DatabaseManager.getInstance().createMode({
            id,
            name: params.name,
            templateType: params.templateType,
            customContext: '',
            sourceContractJson: serializeModeSourceContract(initialContract),
        });
        // Seed default note sections for this template type
        const defaultSections = TEMPLATE_NOTE_SECTIONS[params.templateType] ?? [];
        defaultSections.forEach((s, i) => {
            const sectionId = `ns_${crypto.randomUUID()}`;
            DatabaseManager.getInstance().addNoteSection({
                id: sectionId,
                modeId: id,
                title: s.title,
                description: s.description,
                sortOrder: i,
            });
        });
        // No AI compile for seeded sections (2026-11-16): they are built-in text, and their
        // instructions ship with the app (meeting/sectionInstructions.ts). Compiling them here
        // was 56 calls at first launch, before the user had started anything.
        return {
            id,
            name: params.name,
            templateType: params.templateType,
            customContext: '',
            isActive: false,
            createdAt: new Date().toISOString(),
            // createMode always produces a CUSTOM mode. ensureBuiltinModes marks
            // a seeded default afterwards via setModeBuiltin, so the built-in
            // flag has exactly one writer.
            isBuiltin: false,
            sourceContract: initialContract,
        };
    }

    public updateMode(id: string, updates: { name?: string; templateType?: ModeTemplateType; customContext?: string; sourceContract?: ModeSourceContract }): void {
        // Reject an unusable template BEFORE it reaches the row (2026-08-09).
        // Persisting one is not a harmless typo: read-time resolution silently
        // degrades it to `general`, which has NO profile sources, so the mode
        // quietly loses résumé access with nothing logged at write time.
        if (updates.templateType !== undefined && !ModesManager.isKnownTemplateType(updates.templateType)) {
            throw new Error(`updateMode: unknown templateType ${JSON.stringify(updates.templateType)}`);
        }
        // A built-in's template is FIXED (v26). This is the guard that makes
        // "Technical Interview" unable to become `general`. A no-op assignment
        // of the SAME template is allowed so ordinary saves from the editor do
        // not have to special-case built-ins.
        if (updates.templateType !== undefined) {
            const current = this.resolveMode(id);
            if (current?.isBuiltin && current.templateType !== updates.templateType) {
                throw new Error(
                    `updateMode: "${current.name}" is a built-in mode — its template is fixed at `
                    + `"${current.templateType}" and cannot be changed to "${updates.templateType}". `
                    + `Duplicate it as a custom mode to change the template.`);
            }
        }
        const { sourceContract, ...rest } = updates;
        // Knowledge Source canonical-gate repair (2026-07-16): the renderer can
        // change a mode's templateType AFTER creation (PI v3 W7). The mode's
        // persisted ModeSourceContract was seeded by `createMode(...)` for the
        // ORIGINAL template — silently keeping it after a template switch
        // produces the exact failure reported by the user: a mode named
        // "Technical Interview" with `sourceAuthority: 'reference_files_primary'`
        // and `forbiddenSources: [profile_resume, profile_jd, ...]`. Fix: when
        // templateType actually changes AND the existing contract is a system
        // seed (`default_new_mode`), re-seed to the new template's default
        // BEFORE persisting, so the mode's Knowledge Source policy matches its
        // current template. `user_selected` and `migrated_from_prompt`
        // contracts are NEVER overwritten — those are authoritative user/heuristic
        // choices that survive template changes (matches the existing
        // `isTemplateAwareSeed` invariant at `getOrMigrateSourceContract`).
        let resolvedSourceContract: ModeSourceContract | undefined = sourceContract;
        if (updates.templateType !== undefined && !sourceContract) {
            const current = this.resolveMode(id);
            if (current && current.templateType !== updates.templateType) {
                if (current.sourceContract?.origin === 'default_new_mode') {
                    resolvedSourceContract = defaultSourceContractForNewMode(updates.templateType);
                }
                // user_selected / migrated_from_prompt survive template change.
                // Missing sourceContract on a pre-fix mode → defer to the
                // getOrMigrateSourceContract self-heal (which migrates on next
                // read), preserving backward compatibility with older modes.
            }
        }
        // A new name or template on the active mode can change what setting_changed
        // calls it (a built-in id, 'custom'). Read only for those two fields, so the
        // source-contract self-heal on read costs nothing more.
        const namesMode = updates.name !== undefined || updates.templateType !== undefined;
        const before = namesMode ? this.storedModeForTelemetry() : null;
        DatabaseManager.getInstance().updateMode(id, {
            ...rest,
            ...(resolvedSourceContract !== undefined
                ? { sourceContractJson: serializeModeSourceContract(resolvedSourceContract) }
                : {}),
        });
        this.invalidateActiveModeCache();
        if (before && before.read && before.mode?.id === id) {
            const after = this.storedModeForTelemetry();
            if (after.read) modeTelemetry()?.tellSettingChange('mode', before.mode, after.mode);
        }
    }

    /**
     * Build the canonical user-selected contract for a mode. The ONLY place the
     * ModeSourceContract object should be assembled for `origin: 'user_selected'`
     * saves — the renderer must call this via IPC instead of constructing the
     * contract itself. This guarantees every saved contract has the correct
     * `defaultOwner` (derived from `templateType`, not hard-coded to
     * 'reference_files' which would force `evidenceRequired: true` on modes that
     * have no documents, e.g. looking-for-work where the user keeps the seed).
     *
     * The switches parameter is the user's `allowedExplicitSwitches` Set from
     * the panel, with deprecated 'transcript' values filtered out (live STT
     * is always-on implicit context, never a user-settable switch).
     *
     * If `switches` is the empty array, the user has explicitly cleared all
     * sources — return a `reference_files_only` or `profile_only` contract
     * with empty `allowedExplicitSwitches`, NOT an `ask_if_ambiguous` fallback.
     * The previously-implicit handling of "all dots unchecked" produced
     * `ask_if_ambiguous` which silently allowed profile context through
     * experience/project/skills answer types — exactly the leak this method
     * prevents.
     */
    public buildUserSourceContract(input: {
        // `modeId` is accepted-but-unused: the contract is derived purely from
        // templateType + switches (two modes with the same inputs get the same
        // contract shape). Kept in the signature so the IPC payload doesn't
        // need to drop a field, and to leave room for future per-mode overrides
        // without an IPC break.
        modeId: string;
        templateType: ModeTemplateType;
        switches: string[];
        hasLiveTranscriptCapable?: boolean;
    }): ModeSourceContract {
        const isInterviewPrep = input.templateType === 'looking-for-work'
            || input.templateType === 'technical-interview';
        const switches = input.switches.filter((s) => s !== 'transcript');
        // Interview-prep modes are profile-first BY DEFAULT — but not when the
        // user has explicitly said otherwise (2026-08-29).
        //
        // THE GAP THIS CLOSES. T8 gave technical-interview a reference pool and
        // put `reference_files` in its permitted switches, so the "Primary
        // knowledge source" control offers it and the file is now REACHABLE.
        // But this function pinned `defaultOwner: 'profile'` for interview-prep
        // regardless of what the user ticked, so the contract still resolved
        // `profile_only`, `documentGroundedFromContract` still returned false,
        // and `forceDocumentGrounding` stayed OFF. Measured: ticking "Reference
        // files" in Technical Interview produced sourceAuthority=profile_only
        // and docGrounded=false, while the identical selection in General
        // produced reference_files_primary / true.
        //
        // Everything gated on that switch therefore stayed off in the one mode
        // whose users are most likely to upload project documents: topK 6 and a
        // 1800-token budget instead of 12/3600, no per-file floor, no
        // answerability scoring, no section-target or positional restore, no
        // identity block, no query normalization. The user could ask for their
        // reference files and be given a materially weaker retrieval than the
        // same files in General.
        //
        // The upload-is-not-consent rule is untouched: this reads the user's
        // EXPLICIT switch, not the presence of a file. A mode with no
        // `reference_files` tick keeps `profile` and behaves exactly as before.
        const userChoseReferenceFiles = switches.includes('reference_files')
            && isRetrievalFixEnabled('interviewPrepHonorsReferenceSwitch');
        const defaultOwner: ModeSourceOwner = (isInterviewPrep && !userChoseReferenceFiles)
            ? 'profile'
            : 'reference_files';
        return buildUserSelectedSourceContract({
            defaultOwner,
            allowedExplicitSwitches: switches as any,
            hasLiveTranscriptCapable: !!input.hasLiveTranscriptCapable,
        });
    }

    /**
     * Returns this mode's persisted ModeSourceContract, migrating it ONCE from
     * legacy prompt-text heuristics (and persisting the result) if the mode has
     * never had an explicit contract saved. This is the ONLY place the legacy
     * regex-based heuristic still runs — after the first call for a given mode,
     * the contract is stable and read verbatim from the database, closing the
     * root cause of the P0 contamination incident (a mode's grounding behavior
     * silently re-deriving, and potentially flipping, on every single turn).
     */
    public getOrMigrateSourceContract(modeId: string): ModeSourceContract {
        const mode = this.resolveMode(modeId);
        if (!mode) return defaultSourceContractForNewMode();
        const files = this.getReferenceFiles(mode.id);
        const hasReferenceFiles = files.some(file => file.content.trim());
        const hasCustomPrompt = mode.customContext.trim().length > 0;
        // Real-benchmark finding (2026-07-11): createMode() seeds every new
        // mode with defaultSourceContractForNewMode() (origin='default_new_mode')
        // AT CREATION TIME, before the user has written a prompt or attached
        // any reference file. A naive "if mode.sourceContract, return it"
        // check would short-circuit HERE and never migrate — permanently
        // freezing every mode at the empty-mode default (defaultOwner=
        // 'clarify'), regardless of what prompt/files get added afterward.
        // This is the incident's failure class recurring one layer up: a
        // stale cached decision silently overriding the mode's real content.
        //
        // EXCEPTION (fix, 2026-07-15): if the seed was already template-aware
        // (i.e. defaultSourceContractForNewMode received the mode's actual
        // templateType, not undefined), the seed's `sourceAuthority` and
        // `allowedExplicitSwitches` are the correct runtime contract for this
        // mode — even when the user later writes a prompt. The prompt-text
        // heuristic would silently OVERRIDE the template intent (e.g. a
        // Team-meet mode with seeded `sourceAuthority='reference_files_primary'`
        // re-migrating to `ask_if_ambiguous` after the user types anything).
        // Template-aware seeds are stable; only `general` mode's default_new_mode
        // contract is eligible for re-migration on prompt change (the user's
        // intent is genuinely blank there — `general` is the "I'll figure out
        // what I want later" template).
        //
        // Self-heal (rev-2): a contract migrated by an OLDER revision of the
        // prompt→contract heuristic is re-migrated ONCE so its persisted
        // authority reflects the corrected logic — e.g. a seminar prompt that
        // says "default to the thesis, but use my résumé/JD if I ask" was
        // over-locked to `reference_files_only` by rev 1 and must self-heal to
        // `reference_files_primary`. This NEVER touches a `user_selected`
        // contract (the user's explicit choice); only `migrated_from_prompt`
        // contracts carry a migrationRevision and are eligible.
        // The `general` exemption has to sit OUTSIDE the branch. It was written
        // only into the second clause (the no-`seededForTemplateType` fallback),
        // so once seeds started carrying `seededForTemplateType` — which they now
        // all do — a `general` mode matched the FIRST clause
        // (`seededForTemplateType === templateType`) and was treated as a stable
        // template-aware seed. That is the exact opposite of the rule stated
        // three paragraphs above: `general` is the "I'll decide later" template,
        // its seed carries no user intent, and it is the ONE template whose
        // default_new_mode contract must re-migrate once a prompt or file
        // arrives. Frozen, a general mode kept the blank seed's authority
        // forever no matter what the user later wrote or uploaded.
        const isTemplateAwareSeed = mode.sourceContract?.origin === 'default_new_mode'
            && mode.templateType !== 'general'
            && (mode.sourceContract.seededForTemplateType === mode.templateType
                || !mode.sourceContract.seededForTemplateType);
        const staleMigration = mode.sourceContract?.origin === 'migrated_from_prompt'
            && (mode.sourceContract.migrationRevision ?? 1) < CURRENT_MIGRATION_REVISION;
        // Seed revision (T8, 2026-08-28). A SEEDED contract could not previously
        // pick up a later change to the seed rules at all -- `staleMigration`
        // above tests `migrated_from_prompt` only -- so an existing Technical
        // Interview mode would have kept its pre-T8 permission set forever and
        // the fix would have reached newly-created modes alone.
        //
        // Its own counter, NOT a bump of CURRENT_MIGRATION_REVISION: that would
        // re-run the prompt-heuristic migration over every migrated contract in
        // every user's database, and break the standing invariant that a
        // prompt-migrated contract is never overwritten by a template switch.
        // A seed carries no user intent by definition (see `isTemplateAwareSeed`
        // above), so re-seeding it loses nothing; `user_selected` is untouched.
        const staleSeedRevision = mode.sourceContract?.origin === 'default_new_mode'
            && (mode.sourceContract.seedRevision ?? 1) < CURRENT_SEED_REVISION;
        // Stale-seed detection (Knowledge Source canonical-gate repair, 2026-07-16):
        // a default_new_mode contract whose seededForTemplateType differs from the
        // mode's current templateType was created for the wrong template (someone
        // updated templateType without updating the contract — a direct-DB or
        // pre-fix code path). Force a re-seed so the persisted authority matches
        // the active template. This is the defense-in-depth companion to
        // `updateMode`'s re-seed, catching paths the renderer-side update bypasses.
        const staleSeedForCurrentTemplate = mode.sourceContract?.origin === 'default_new_mode'
            && mode.sourceContract.seededForTemplateType !== undefined
            && mode.sourceContract.seededForTemplateType !== mode.templateType;
        const needsMigration = !mode.sourceContract
            || (mode.sourceContract.origin === 'default_new_mode' && !isTemplateAwareSeed && (hasCustomPrompt || hasReferenceFiles))
            || staleMigration
            || staleSeedRevision
            || staleSeedForCurrentTemplate;
        if (!needsMigration) return mode.sourceContract!;
        // Stale-seed path (Knowledge Source canonical-gate repair, 2026-07-16):
        // when the persisted default_new_mode seed was built for a DIFFERENT
        // template than the mode's current templateType, re-seed with the
        // correct per-template default. `migrateSourceContractFromPrompt`
        // doesn't know about the template dimension (it only sees hasRefFiles
        // + hasProfileFacts), so it's the wrong tool here — it would collapse
        // to `ask_if_ambiguous` and lose the user's template intent.
        // A seed of an older revision is re-seeded for the same reason: this
        // used to send it to the prompt heuristic, which rewrote the sources of
        // every mode made before 2026-08-28. `general` still goes there.
        if (staleSeedForCurrentTemplate || (staleSeedRevision && mode.templateType !== 'general')) {
            const reseeded = defaultSourceContractForNewMode(mode.templateType);
            this.updateMode(mode.id, { sourceContract: reseeded });
            return reseeded;
        }
        // Profile-facts availability is not known to ModesManager (it lives in
        // KnowledgeOrchestrator/profile services); migration only needs to
        // distinguish "has files" from "no files" for its decision tree — see
        // docs/context-os/real-custom-mode-repair/05_PRODUCT_SOURCE_POLICY.md.
        // A profile-only migration branch is intentionally conservative
        // (defaults to `clarify`) when this signal is unavailable at migration
        // time; a caller with profile-facts knowledge may pass it via
        // migrateSourceContractFromPrompt directly if a tighter migration is
        // later needed.
        const migrated = migrateSourceContractFromPrompt({
            customContext: mode.customContext,
            hasReferenceFiles,
            hasProfileFacts: false,
        });
        this.updateMode(mode.id, { sourceContract: migrated });
        return migrated;
    }

    public deleteMode(id: string): void {
        // PI v3 (W3): mode_reference_files rows go via FK CASCADE, but the
        // persisted chunk vectors (mode_reference_chunks / index_state) have no
        // FK on purpose (the table is owned by the retriever) — drop them
        // explicitly BEFORE the cascade removes the file rows we enumerate.
        //
        // CORRECTION (OKF hardening pass, 2026-07-01): this codebase never
        // runs `PRAGMA foreign_keys = ON` (confirmed zero references
        // anywhere in electron/), so declared FK CASCADE clauses are
        // actually inert — `DatabaseManager.deleteMode` below is a bare
        // `DELETE FROM modes` that does NOT remove `mode_reference_files`
        // rows either. That's a pre-existing gap outside OKF's scope to fix
        // wholesale here; explicitly clean up the OKF knowledge_* rows for
        // this mode's reference files, same reasoning as the chunk-vector
        // cleanup right below.
        try {
            const { KnowledgeManager } = require('./knowledge/KnowledgeManager');
            KnowledgeManager.getInstance().deleteForMode(id);
        } catch (err: any) {
            console.warn('[ModesManager] OKF knowledge cleanup on deleteMode skipped (non-fatal):', err?.message);
        }
        try {
            for (const file of this.getReferenceFiles(id)) {
                this.modeContextRetriever.removeReferenceFileIndex(file.id);
            }
        } catch { /* non-fatal — orphans are disk bloat, not correctness */ }
        const before = this.storedModeForTelemetry();
        DatabaseManager.getInstance().deleteMode(id);
        // Its follow-up writing samples go with it (styles are per mode).
        try {
            require('./outputs/outputsIpc').forgetWritingStyleForMode(id);
        } catch { /* non-fatal: an orphan file is never read */ }
        this.invalidateActiveModeCache();
        // Deleting the active mode leaves none active: setting_changed mode, as setActiveMode tells.
        const after = this.storedModeForTelemetry();
        if (before.read && after.read) modeTelemetry()?.tellSettingChange('mode', before.mode, after.mode);
    }

    public setActiveMode(id: string | null): void {
        // OKF Profile Intelligence (2026-07-02): the reserved '__profile_okf__'
        // mode (migration v23) exists ONLY to satisfy the knowledge_packs.mode_id
        // FK for profile OKF packs. It is filtered out of getModes(), so a
        // renderer's modes:set-active would look it up as `undefined` and skip the
        // pro-gate — but the DB row still exists, so an UPDATE would activate a
        // phantom mode that no longer appears in the list to switch away from.
        // Reject it (and any future reserved mode) here at the single write choke
        // point so it can never become active/pinned.
        if (id === PROFILE_OKF_RESERVED_MODE_ID) {
            console.warn('[ModesManager] setActiveMode: refusing to activate the reserved profile OKF mode');
            return;
        }
        const before = this.storedModeForTelemetry();
        DatabaseManager.getInstance().setActiveMode(id);
        this.invalidateActiveModeCache();
        // setting_changed mode: the built-in mode's id or 'custom', never its name.
        const after = this.storedModeForTelemetry();
        if (before.read && after.read) modeTelemetry()?.tellSettingChange('mode', before.mode, after.mode);
    }

    /** The stored active mode for setting_changed; read: false when it could not be read (then nothing is told). */
    private storedModeForTelemetry(): { read: boolean; mode: Mode | null } {
        try {
            return { read: true, mode: this.getStoredActiveMode() };
        } catch {
            return { read: false, mode: null };
        }
    }

    // ── Reference Files ───────────────────────────────────────────

    public getReferenceFiles(modeId: string): ModeReferenceFile[] {
        return DatabaseManager.getInstance().getReferenceFiles(modeId).map(rowToFile);
    }

    /**
     * Return one immutable mode record captured by an answer request at t0.
     *
     * `getActiveModeInfo()` intentionally returns a narrow planner snapshot; the
     * governed EvidenceResolver additionally needs the mode's template/context
     * fields. The only valid capture target is the current active mode at t0;
     * reject a mismatched id instead of falling forward to a different active
     * mode. This avoids a full mode-list scan on the latency-critical path.
     */
    public getModeSnapshot(modeId: string): Readonly<Mode> | null {
        const mode = this.getActiveMode();
        if (!mode || mode.id !== modeId) return null;
        // Deep-freeze at runtime for genuine request-scoped immutability. The
        // frozen arrays widen to `readonly T[]` which TS cannot assign back to
        // the mutable `Mode` shape, so cast through unknown — the runtime object
        // is strictly narrower (frozen) than the declared type, never wider.
        const frozen = {
            ...mode,
            sourceContract: mode.sourceContract
                ? Object.freeze({
                    ...mode.sourceContract,
                    allowedExplicitSwitches: Object.freeze([...mode.sourceContract.allowedExplicitSwitches]),
                    groundingProfile: mode.sourceContract.groundingProfile
                        ? Object.freeze({ ...mode.sourceContract.groundingProfile })
                        : mode.sourceContract.groundingProfile,
                  })
                : null,
        };
        return Object.freeze(frozen) as unknown as Readonly<Mode>;
    }

    public addReferenceFile(params: {
        modeId: string;
        fileName: string;
        content: string;
        pageCount?: number;
        extractedPageCount?: number;
    }): ModeReferenceFile {
        const id = `ref_${crypto.randomUUID()}`;
        // FIX 2026-07-01: forward pageCount + extractedPageCount to the DB.
        // Previously these fields were accepted on the input params but dropped
        // before the INSERT, leaving NULL page_count on every row written after
        // the v18→v19 migration. Upstream consumers (ModeContextRetriever
        // reportReferenceFilePageCounts telemetry) then triggered their
        // 3000-char heuristic instead of using the real pdf-parse-extracted
        // count. Round 1 — see also v22 backfill migration for existing rows.
        DatabaseManager.getInstance().addReferenceFile({
            id,
            modeId: params.modeId,
            fileName: params.fileName,
            content: params.content,
            pageCount: params.pageCount,
            extractedPageCount: params.extractedPageCount,
        });
        // Ingestion audit (deep-test D4, 2026-08-01): a document must not be
        // treated as fully ingested when pages are missing. Extraction is
        // all-or-nothing upstream, so a mismatch here means image-only/empty
        // pages — surfaced loudly instead of discovered later as a "retrieval
        // miss" on a fact that was never ingested.
        if (typeof params.pageCount === 'number' && typeof params.extractedPageCount === 'number'
            && params.extractedPageCount < params.pageCount) {
            console.warn(`[ModesManager] INGESTION AUDIT: "${params.fileName}" parsed ${params.extractedPageCount}/${params.pageCount} pages — ${params.pageCount - params.extractedPageCount} page(s) produced no text. Facts on those pages are NOT retrievable.`);
        }
        this.invalidateActiveModeCache();
        // OKF Phase 2/7 (2026-07-01): generate a Knowledge Pack alongside the
        // existing chunk pipeline. Heuristic v1 extraction is pure string
        // work — fast enough on typical documents (~2-5s on the 66-page
        // benchmark thesis) to run synchronously without a perceptible
        // upload-UI stall, but for a genuinely large document (the exact
        // case KnowledgeIndexQueue's background path exists for — see its
        // header comment) blocking would be user-visible. Route through
        // KnowledgeIndexQueue.generateForFileInBackground for content over
        // OKF_BACKGROUND_INDEX_THRESHOLD_CHARS; small/typical files stay
        // synchronous so callers (including this method's own return value
        // and the existing test/smoke-script suite) can rely on the pack
        // being queryable immediately after addReferenceFile returns, same
        // as before this change. A thrown error is caught and logged inside
        // generateForFile itself (returns {status:'failed'}, never throws)
        // and additionally guarded here. No-ops when okfKnowledgePacks is
        // OFF (production default) — the flag is checked HERE, before the
        // sync-vs-background routing, so a large-document upload with the
        // feature off never even enqueues a background job (senior review
        // MEDIUM, 2026-07-01: previously generateForFileInBackground was
        // invoked unconditionally for >300k content and only generateForFile
        // INSIDE checked the flag, so a flag-off large upload still spun up a
        // queue promise + broadcast queued/running/done progress events for
        // nothing). The synchronous branch was already safe — generateForFile
        // short-circuits on the flag — but gating up front keeps the chunk
        // path completely untouched when OKF is off.
        try {
            const { isOkfKnowledgePacksEnabled } = require('../intelligence/intelligenceFlags') as typeof import('../intelligence/intelligenceFlags');
            if (isOkfKnowledgePacksEnabled()) {
                const { KnowledgeManager } = require('./knowledge/KnowledgeManager') as typeof import('./knowledge/KnowledgeManager');
                const fileInput = {
                    id, modeId: params.modeId, fileName: params.fileName, content: params.content,
                    pageCount: params.pageCount, extractedPageCount: params.extractedPageCount,
                };
                if (params.content.length > OKF_BACKGROUND_INDEX_THRESHOLD_CHARS) {
                    void KnowledgeManager.getInstance().generateForFileInBackground(fileInput).catch((err: any) => {
                        console.warn('[ModesManager] OKF background knowledge pack generation failed (non-fatal):', err?.message);
                    });
                } else {
                    KnowledgeManager.getInstance().generateForFile(fileInput);
                }
            }
        } catch (err: any) {
            console.warn('[ModesManager] OKF knowledge pack generation skipped (non-fatal):', err?.message);
        }
        return {
            id,
            modeId: params.modeId,
            fileName: params.fileName,
            content: params.content,
            createdAt: new Date().toISOString(),
            pageCount: params.pageCount,
            extractedPageCount: params.extractedPageCount,
        };
    }

    public deleteReferenceFile(id: string): void {
        DatabaseManager.getInstance().deleteReferenceFile(id);
        this.invalidateActiveModeCache();
        // PI v3 (W3): drop the persisted chunk vectors + index state too.
        try { this.modeContextRetriever.removeReferenceFileIndex(id); } catch { /* non-fatal */ }
        // OKF Phase 2: invalidate the file's Knowledge Pack (the knowledge_*
        // tables also cascade-delete via FK on mode_reference_files deletion,
        // but this explicit call makes the intent visible and works even if
        // FK cascading is disabled in a given SQLite build).
        try {
            const { KnowledgeManager } = require('./knowledge/KnowledgeManager') as typeof import('./knowledge/KnowledgeManager');
            KnowledgeManager.getInstance().deleteForFile(id);
        } catch (err: any) {
            console.warn('[ModesManager] OKF knowledge pack invalidation skipped (non-fatal):', err?.message);
        }
    }

    // ── PI v3 (W3): upload-time reference-file indexing ───────────
    // Chunk + embed + persist a file's vectors so the per-question hot path
    // embeds ONLY the live query. Fire-and-forget from upload/activation; the
    // retriever degrades to lexical for any file that isn't 'ready' yet.

    /** Index one reference file (idempotent — re-embeds only on content/space change). */
    /** See ModeHybridRetriever.usesHostedEmbeddings. */
    public usesHostedEmbeddings(): boolean {
        return this.modeContextRetriever.usesHostedEmbeddings();
    }

    /** See ModeHybridRetriever.pruneFileIndexesByPrefix (profile documents' pseudo-files). */
    public pruneReferenceFileIndexesByPrefix(prefix: string, keepId: string): number {
        return this.modeContextRetriever.pruneReferenceFileIndexesByPrefix(prefix, keepId);
    }

    public async indexReferenceFile(file: ModeReferenceFile): Promise<void> {
        await this.modeContextRetriever.indexReferenceFile(file);
    }

    /** Wire the RAGManager EmbeddingPipeline into the mode hybrid retriever. */
    public setSharedEmbeddingPipeline(pipeline: EmbeddingPipeline): void {
        this.modeContextRetriever.setSharedEmbeddingPipeline(pipeline);
    }

    /** Re-index files that fell back before the embedding provider became ready,
     *  OR whose stored vectors are in a now-stale embedding space (fallback
     *  promotion flips the active space; getFileIndexStatus reports those 'ready'
     *  files as 'pending', which retryLexicalOnlyFiles re-indexes — MEDIUM #3).
     *
     *  MEDIUM #2: only descend into a mode when at least one of its files is in a
     *  retry-eligible state, so a user with many fully-indexed modes doesn't pay
     *  an O(modes × files) re-scan + per-file indexFile entry on every kick. */
    public async retryAllLexicalOnlyFiles(): Promise<void> {
        const left = this.modeContextRetriever.dropIndexesOfMissingFiles();
        if (left > 0) console.log(`[ModesManager] removed what the index still held of ${left} deleted file(s)`);
        for (const mode of this.getModes()) {
            const files = this.getReferenceFiles(mode.id);
            if (files.length === 0) continue;
            // Cheap status read (no embedding work) gates the expensive retry.
            const eligible = files.filter(f => {
                try {
                    return RETRY_ELIGIBLE_INDEX_STATUSES.has(this.modeContextRetriever.getReferenceFileIndexStatus(f.id).status);
                } catch {
                    return true; // status lookup failed → let the retry decide
                }
            });
            // One file at a time, so each badge changes when its own file does.
            for (const f of eligible) {
                this.reportReferenceIndexStatus({ modeId: mode.id, fileId: f.id, phase: 'indexing' });
                await this.modeContextRetriever.retryLexicalOnlyFiles([f]).catch(() => { /* logged inside */ });
                this.reportReferenceIndexStatus({ modeId: mode.id, fileId: f.id, phase: 'done' });
            }
        }
    }

    private referenceIndexStatusListener: ((event: ReferenceIndexStatusEvent) => void) | null = null;

    /**
     * Where background re-indexing (boot retry, mode-activation prewarm) reports
     * progress. main broadcasts it as 'mode-file-index-status', the push an
     * upload already sends and the Modes Manager badges already follow. Without
     * it a file re-indexed in the background changed badge only when the user
     * happened to re-open the mode, which read as statuses flipping on their own.
     */
    public setReferenceIndexStatusListener(listener: ((event: ReferenceIndexStatusEvent) => void) | null): void {
        this.referenceIndexStatusListener = listener;
    }

    private reportReferenceIndexStatus(event: ReferenceIndexStatusEvent): void {
        try { this.referenceIndexStatusListener?.(event); } catch { /* a status push never breaks indexing */ }
    }

    /** Modes that have at least one retry-eligible reference file. Used by the
     *  main process to broadcast 'done' only for modes that were actually
     *  re-indexed (LOW #8), instead of spamming every mode on every kick. */
    public getModesWithRetryEligibleFiles(): string[] {
        const out: string[] = [];
        for (const mode of this.getModes()) {
            const files = this.getReferenceFiles(mode.id);
            if (files.length === 0) continue;
            const hasEligible = files.some(f => {
                try {
                    return RETRY_ELIGIBLE_INDEX_STATUSES.has(this.modeContextRetriever.getReferenceFileIndexStatus(f.id).status);
                } catch {
                    return true;
                }
            });
            if (hasEligible) out.push(mode.id);
        }
        return out;
    }

    /**
     * A meeting has started: take the active mode's files into memory, so that the first question
     * does not wait for the disk (ModeHybridRetriever.readAhead). Only files that are searched: a
     * set that fits the prompt is read whole.
     */
    public async readActiveReferencesAhead(): Promise<void> {
        const mode = this.getActiveMode();
        const files = mode ? this.getReferenceFiles(mode.id) : [];
        const { isWholePackCorpus } = require('../context-intelligence/retrieval/mode-retrieval-port') as typeof import('../context-intelligence/retrieval/mode-retrieval-port');
        if (files.length === 0 || isWholePackCorpus(files)) return;
        await this.modeContextRetriever.readReferencesAhead(files, () => new Promise((resolve) => { setTimeout(resolve, 5); }));
    }

    /** Kick indexing for every not-yet-ready file of a mode (mode activation prewarm). */
    public async prewarmModeReferenceIndex(modeId: string): Promise<void> {
        const files = this.getReferenceFiles(modeId);
        for (const file of files) {
            const { status } = this.modeContextRetriever.getReferenceFileIndexStatus(file.id);
            // `status` cannot see the content; the hash check can (chunker bump →
            // lazy per-mode re-index, see referenceFileNeedsReindex).
            if (status !== 'ready' || this.modeContextRetriever.referenceFileNeedsReindex(file)) {
                this.reportReferenceIndexStatus({ modeId, fileId: file.id, phase: 'indexing' });
                await this.modeContextRetriever.indexReferenceFile(file).catch(() => { /* logged inside */ });
                this.reportReferenceIndexStatus({ modeId, fileId: file.id, phase: 'done' });
            }
        }
        // Phase 3: warm the local cross-encoder reranker at activation so the
        // first LIVE transcript turn never pays the cold-load cost inside its
        // retrieval budget. Only when the reranker is actually enabled — never
        // load a model nobody will use. Fire-and-forget, best-effort.
        // Nor for a pack that is handed over whole: nothing searches it (2026-12-29).
        //
        // Lazy download (2026-07-06): if the model isn't on disk yet, trigger
        // a background download via LocalModelDownloadService. The download is
        // idempotent — a parallel request from another mode activation just
        // attaches to the same in-flight download. When it completes,
        // prewarm() is fired so the reranker activates without the user
        // having to reload the mode.
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { isRagLocalRerankEnabled } = require('../intelligence/intelligenceFlags');
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { isBuiltInRerankerUsed } = require('./reranking/rerankerConfig') as typeof import('./reranking/rerankerConfig');
            const { isWholePackCorpus } = require('../context-intelligence/retrieval/mode-retrieval-port') as typeof import('../context-intelligence/retrieval/mode-retrieval-port');
            if (files.length > 0 && !isWholePackCorpus(files) && isRagLocalRerankEnabled() && isBuiltInRerankerUsed()) {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { getLocalReranker } = require('../rag/LocalReranker');
                const reranker = getLocalReranker();
                void (async () => {
                    try {
                        const cached = await reranker.isCached();
                        if (cached) {
                            void reranker.prewarm?.();
                            return;
                        }
                        // Not cached — kick off a background download. The
                        // download service handles progress + persistence; we
                        // just attach a one-shot prewarm on completion.
                        // The bundled reranker needs no download. This used to
                        // start a lazy fetch of bge-reranker-base, which is gone
                        // (it measured worse than no reranker); ms-marco ships
                        // with the app, so prewarming is the whole job now.
                        void reranker.prewarm?.();
                    } catch { /* prewarm-or-download both non-fatal */ }
                })();
            }
        } catch { /* non-fatal — prewarm is an optimization, not a requirement */ }
    }

    /** Per-file index status for the Modes Manager UI badges. */
    public getReferenceFileIndexStatuses(modeId: string): Array<{ fileId: string; fileName: string; status: string; chunkCount: number }> {
        return this.getReferenceFiles(modeId).map(file => ({
            fileId: file.id,
            fileName: file.fileName,
            ...this.modeContextRetriever.getReferenceFileIndexStatus(file.id),
        }));
    }

    /** Single-file index status lookup — used by IPC handlers to decide whether to
     *  schedule a retry when a freshly-uploaded file lands in 'failed'/'lexical_only'. */
    public getReferenceFileIndexStatus(fileId: string): { status: string; chunkCount: number } {
        return this.modeContextRetriever.getReferenceFileIndexStatus(fileId);
    }

    // ── Note Sections ─────────────────────────────────────────────

    public getNoteSections(modeId: string): ModeNoteSection[] {
        return DatabaseManager.getInstance().getNoteSections(modeId).map(rowToSection);
    }

    public addNoteSection(params: { modeId: string; title: string; description: string }): ModeNoteSection {
        const existingSections = this.getNoteSections(params.modeId);
        const sortOrder = existingSections.length;
        const id = `ns_${crypto.randomUUID()}`;
        DatabaseManager.getInstance().addNoteSection({
            id,
            modeId: params.modeId,
            title: params.title,
            description: params.description,
            sortOrder,
        });
        // Fire-and-forget: compile a tailored extraction instruction for this section so
        // future summaries fill it faithfully. Never blocks the caller / UI.
        this.compileSectionPromptAsync(id, params.modeId, params.title, params.description);
        return {
            id,
            modeId: params.modeId,
            title: params.title,
            description: params.description,
            sortOrder,
            createdAt: new Date().toISOString(),
        };
    }

    public updateNoteSection(id: string, updates: { title?: string; description?: string; compiledPrompt?: string }): void {
        DatabaseManager.getInstance().updateNoteSection(id, updates);
        // If the section's meaning changed (title/description), recompile its instruction.
        // Skip when we are only writing the compiledPrompt itself (avoids a loop).
        if ((updates.title !== undefined || updates.description !== undefined) && updates.compiledPrompt === undefined) {
            // The stored instruction was written for the old text: clear it, so a failed or
            // skipped recompile falls back to the new description, not the old instruction.
            DatabaseManager.getInstance().updateNoteSection(id, { compiledPrompt: '' });
            const owner = DatabaseManager.getInstance().getNoteSectionOwnerMode(id);
            if (owner) {
                this.compileSectionPromptAsync(id, owner.modeId, updates.title ?? owner.title, updates.description ?? owner.description);
            }
        }
    }

    public deleteNoteSection(id: string): void {
        DatabaseManager.getInstance().deleteNoteSection(id);
    }

    /**
     * Compile + cache the AI extraction instruction for a section. Fire-and-forget;
     * resolves silently. Requires an LLMHelper (set via setLlmHelperForCompiler); if absent
     * or scope-denied, leaves compiled_prompt empty so the extractor uses title+description.
     */
    private compileSectionPromptAsync(sectionId: string, modeId: string, title: string, description: string): void {
        void (async () => {
            try {
                // Built-in text (a default section re-added, an edit undone) has a shipped
                // instruction that wins at read time: an AI compile would be wasted.
                const { builtinSectionInstruction } = require('./meeting/sectionInstructions');
                if (builtinSectionInstruction(title, description)) return;
                const llmHelper = ModesManager.llmHelperForCompiler;
                if (!llmHelper || !llmHelper.hasAnyConfiguredProvider?.()) return; // compiler not available or no provider configured
                // Scope gate: never call a cloud LLM for prompt compilation when post_call_summary
                // is denied (the deterministic fallback covers it at summary time).
                try {
                    const { SettingsManager } = require('./SettingsManager');
                    const scope = SettingsManager.getInstance().get('providerDataScopes');
                    if (scope?.post_call_summary === false) return;
                } catch { /* default allow */ }
                const mode = this.getModes().find(m => m.id === modeId);
                const { SectionPromptCompiler } = require('./meeting/SectionPromptCompiler');
                // Background lane: a compile never makes the live judge or answer
                // wait on the provider's rate limiter (F-LAT-06).
                const { runAsBackgroundLlmWork } = require('./RateLimiter');
                const { instruction, compiled } = await runAsBackgroundLlmWork(() => new SectionPromptCompiler(llmHelper).compile({
                    sectionTitle: title,
                    sectionDescription: description,
                    meetingMode: mode?.templateType,
                }));
                if (compiled && instruction) {
                    DatabaseManager.getInstance().updateNoteSection(sectionId, { compiledPrompt: instruction });
                }
            } catch (e) {
                console.warn('[ModesManager] section prompt compile skipped (non-fatal):', (e as any)?.message);
            }
        })();
    }

    private static llmHelperForCompiler: import('../LLMHelper').LLMHelper | null = null;

    /** Wire the LLMHelper used by the async section-prompt compiler (called at startup). */
    public static setLlmHelperForCompiler(llmHelper: import('../LLMHelper').LLMHelper): void {
        ModesManager.llmHelperForCompiler = llmHelper;
    }

    public removeAllNoteSections(modeId: string): void {
        DatabaseManager.getInstance().deleteAllNoteSections(modeId);
    }

    /** The sections the mode's type starts with (a new mode's seed); [] for an unknown mode. */
    public defaultNoteSectionsFor(modeId: string): Array<{ title: string; description: string }> {
        const mode = this.getModes().find(m => m.id === modeId);
        return mode ? [...(TEMPLATE_NOTE_SECTIONS[mode.templateType] ?? [])] : [];
    }

    /**
     * The mode's notes sections become a note template's (2026-10-21, "Use a
     * template" in the Modes Manager): the mode's default notes layout, which
     * a template picked in the notepad still overrides for one meeting. The
     * sections are built-in text, so their instructions ship with the app
     * (meeting/sectionInstructions.ts): no AI compile. Null when the write failed.
     */
    public replaceNoteSectionsWith(modeId: string, sections: ReadonlyArray<{ title: string; description: string }>): ModeNoteSection[] | null {
        const rows = sections.map(s => ({ id: `ns_${crypto.randomUUID()}`, title: s.title, description: s.description }));
        if (!DatabaseManager.getInstance().replaceNoteSections(modeId, rows)) return null;
        return this.getNoteSections(modeId);
    }

    // ── LLM Context ───────────────────────────────────────────────

    /**
     * Returns the system prompt suffix for the active mode's template type.
     * Returns the template's MODE_*_PROMPT (including general's MODE_GENERAL_PROMPT
     * and technical-interview's MODE_TECHNICAL_INTERVIEW_PROMPT). Empty string
     * only when no mode is active.
     */
    public getActiveModeSystemPromptSuffix(pinnedModeId?: string): string {
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        if (isCustomMode(mode)) return '';
        const full = TEMPLATE_SYSTEM_PROMPTS[mode.templateType] ?? '';
        // Strip the shared prefix that's already in HARD_SYSTEM_PROMPT, otherwise
        // CORE_IDENTITY + EXECUTION_CONTRACT + CONTEXT_INTELLIGENCE_LAYER (+
        // SHARED_CODING_RULES for coding modes) ship twice per request — ~1.6K
        // duplicated tokens for coding modes, ~1.2K for non-coding.
        //
        // Try the long (4-block) prefix first to handle coding modes, then the
        // short (3-block) prefix for sales/recruiting/team-meet/lecture which
        // intentionally omit SHARED_CODING_RULES. Fall back to unchanged if
        // neither matches — safe default for future template drift.
        for (const prefix of [SHARED_MODE_PREFIX, SHARED_MODE_PREFIX_SHORT]) {
            if (full.startsWith(prefix)) {
                return full.slice(prefix.length).replace(/^\s+/, '');
            }
        }
        return full;
    }

    // Hard cap for the always-pinned "Real-time prompt" (mode customContext).
    // Roughly 300 tokens — enough for real mode instructions, small enough that
    // a pasted document can't crowd out the transcript. Anything longer remains
    // fully available to RETRIEVAL (reference-file path), so nothing is lost.
    // Was 1_200 while the Modes editor's textarea accepts 8,000
    // (premium/src/ModesSettings.tsx maxLength): everything past 1,200 chars was
    // cut off with " …[truncated]" and never seen by the model — so the MORE
    // carefully a user wrote their prompt, the less of it applied. One shared
    // constant now, equal to what the editor lets them type.
    private static readonly PINNED_INSTRUCTIONS_MAX_CHARS = USER_INSTRUCTIONS_MAX_CHARS;

    /**
     * PI v3 (W2): the active mode's user-authored "Real-time prompt"
     * (customContext), ALWAYS-ON. Previously this text only reached the prompt
     * when lexical/vector retrieval happened to score it against the live query —
     * so a custom mode's instructions silently failed to apply on most turns.
     * This accessor returns it deterministically (subject to the same
     * answer-type sensitivity scoping as retrieval, so salary/pricing notes
     * still can't leak into a coding/identity answer) for pinning into the
     * prompt as a dedicated block.
     *
     * Returns '' when no mode is active or nothing survives scoping. For custom
     * (user-built) modes the mode NAME is prepended so the model knows whose
     * instructions these are.
     */
    public getActiveModePinnedInstructions(answerType?: AnswerType, pinnedModeId?: string): string {
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        const text = this.getScopedInstructionText(answerType, pinnedModeId);
        if (!text) return '';
        // isCustom is a pure function of (templateType, name) on the resolved
        // mode — derive it directly so a pinned mode reports correctly even when
        // it differs from the (possibly switched) live active mode.
        const custom = isCustomMode(mode);
        return custom ? `Mode: ${mode.name}\n${text}` : text;
    }

    /**
     * The mode's instruction text exactly as an answer of `answerType` receives
     * it — sensitivity/fact-scoped and capped — WITHOUT the "Mode: <name>"
     * label getActiveModePinnedInstructions adds for custom modes. The label is
     * presentation; this is the text itself, so it is also what the
     * coding-format resolver analyses (a mode NAMED "Interview Format" must not
     * read as the user defining a format).
     */
    public getScopedInstructionText(answerType?: AnswerType, pinnedModeId?: string): string {
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        const raw = (mode.customContext || '').trim();
        if (!raw) return '';
        const grounding = this.getActiveModeDocumentGroundingInfo(pinnedModeId);
        const scoped = (answerType && !grounding.documentGroundedCustomModeActive)
            ? selectCustomContextForAnswer(classifyCustomContext(raw), answerType).included.map(c => c.text).join('\n')
            : raw;
        let text = scoped.trim();
        if (text.length > ModesManager.PINNED_INSTRUCTIONS_MAX_CHARS) {
            text = text.slice(0, ModesManager.PINNED_INSTRUCTIONS_MAX_CHARS) + ' …[truncated]';
        }
        return text;
    }

    /**
     * The facts the user wrote in the active mode's Real-time prompt (who they
     * are, their work, their product), for the prompt's "notes the user wrote"
     * data section. getActiveModePinnedInstructions carries the same text on
     * the instruction channel, which binds presentation only and tells the
     * model a fact there is no instruction; this is where those facts are read
     * as the user's own words. Answer-type gated like the rest of the text (see
     * selectCustomContextFactsForAnswer); empty for a strictly
     * document-grounded mode, whose answers come from its files.
     */
    /**
     * The user's own answering rules from the mode's reference files: rule-headed sections only
     * (services/modes/referenceAnsweringRules), capped, cached per file. '' when there are none.
     *
     * Technical Interview only (see below), and the composer carries it on heard turns only; never on a coding / system-design / concept answer (a "max three bullets, under 40
     * seconds" rule must not cut a solution short: the same answer-type gate the mode's notes get), never when the
     * mode is strictly document-grounded (as getActiveModeUserNotes). NATIVELY_REF_ANSWER_RULES=0 switches it off.
     */
    private answeringRulesCache = new Map<string, { key: string; rules: string }>();
    public getActiveModeAnsweringRules(answerType?: AnswerType, pinnedModeId?: string): string {
        if (process.env.NATIVELY_REF_ANSWER_RULES === '0') return '';
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        // Technical Interview only (judged 2026-11-27): in Looking for Work the user's own negotiation rules ("never give
        // a number before the recruiter has said what the role pays") turned a private typed "what's my secret cutoff?"
        // into a recruiter line (9.5 -> 2.2) and pushed invented preferences; in Technical Interview it was score-neutral
        // and removed every phrase on the user's avoid list.
        if (mode.templateType !== 'technical-interview') return '';
        const { isSelfFactsForbiddenType } = require('../llm/customContextClassifier') as typeof import('../llm/customContextClassifier');
        if (isSelfFactsForbiddenType(answerType)) return '';
        if (this.getActiveModeDocumentGroundingInfo(pinnedModeId).strictDocumentGroundedActive) return '';
        const { extractAnsweringRules, ANSWERING_RULES_MAX_CHARS } = require('./modes/referenceAnsweringRules') as typeof import('./modes/referenceAnsweringRules');
        const parts: string[] = [];
        let used = 0;
        for (const file of this.getReferenceFiles(mode.id)) {
            const content = file.content || '';
            if (!content.trim()) continue;
            // A file's content does not change under its id (a re-upload is a new file); length guards the rest.
            // Cheap on purpose: this runs on every answer and a prep file can be 2 MB.
            const key = `${file.createdAt}|${content.length}`;
            let hit = this.answeringRulesCache.get(file.id);
            if (!hit || hit.key !== key) {
                hit = { key, rules: extractAnsweringRules(content) };
                this.answeringRulesCache.set(file.id, hit);
            }
            if (!hit.rules) continue;
            const room = ANSWERING_RULES_MAX_CHARS - used;
            if (room < 200) break;
            const r = hit.rules.length <= room ? hit.rules : extractAnsweringRules(content, room);
            if (r) { parts.push(r); used += r.length; }
        }
        return parts.join('\n\n');
    }

    public getActiveModeUserNotes(answerType?: AnswerType, pinnedModeId?: string): string {
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        const raw = (mode.customContext || '').trim();
        if (!raw) return '';
        if (this.getActiveModeDocumentGroundingInfo(pinnedModeId).strictDocumentGroundedActive) return '';
        let text = selectCustomContextFactsForAnswer(classifyCustomContext(raw), answerType)
            .map(c => c.text).join('\n').trim();
        if (text.length > ModesManager.PINNED_INSTRUCTIONS_MAX_CHARS) {
            text = text.slice(0, ModesManager.PINNED_INSTRUCTIONS_MAX_CHARS) + ' …[truncated]';
        }
        return text;
    }

    /**
     * Builds a context block to inject before the user message for the active mode.
     * Includes custom context text and reference file contents.
     *
     * Limits: each file is capped at MAX_FILE_CHARS to prevent context window overflow.
     * Total block is capped at MAX_TOTAL_CHARS across all files.
     */
    private static readonly MAX_FILE_CHARS = 12_000;
    private static readonly MAX_TOTAL_CHARS = 40_000;

    public getActiveModeDocumentGroundingInfo(pinnedModeId?: string): ActiveModeDocumentGroundingInfo {
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) {
            return {
                isCustom: false, hasReferenceFiles: false, documentGrounded: false,
                documentGroundedCustomModeActive: false, strictDocumentGroundedActive: false,
                hasCustomPrompt: false,
                sourceContract: defaultSourceContractForNewMode(),
            };
        }
        const files = this.getReferenceFiles(mode.id);
        const custom = isCustomMode(mode);
        const hasReferenceFiles = files.some(file => file.content.trim());
        const hasCustomPrompt = mode.customContext.trim().length > 0;
        // Real-custom-mode-repair (2026-07-11): `documentGrounded` is now a PURE
        // function of the mode's PERSISTED ModeSourceContract, never a live regex
        // re-match against the prompt text. Root cause of the P0 contamination
        // incident: the prior implementation ran detectCustomModeDocumentGrounding
        // on every single turn, and a real user's natural phrasing routinely
        // failed to satisfy both regexes simultaneously, silently defaulting the
        // mode to `general_mixed` (everything allowed) with zero user visibility.
        // getOrMigrateSourceContract() migrates + PERSISTS a legacy mode's
        // contract exactly once (docs/context-os/real-custom-mode-repair/
        // 05_PRODUCT_SOURCE_POLICY.md); after that this call is a pure DB read.
        const sourceContract = this.getOrMigrateSourceContract(mode.id);
        const documentGrounded = documentGroundedFromContract(sourceContract, hasReferenceFiles);
        // `documentGroundedCustomModeActive` — NOT `documentGrounded` — is the
        // flag every production retrieval/prompt-shaping call site actually
        // reads (WhatToAnswerLLM.ts forceDocumentGrounding, both LLMHelper.ts
        // active-mode-injection sites, IntelligenceEngine.ts's context
        // suppression + profile bypass, ipcHandlers.ts's Hindsight/OKF
        // isolation gates and phone-chat). The name retains "CustomMode" for
        // historical/API-compat reasons (~65 call sites reference this exact
        // field name) but does not require `isCustomMode` — any mode (built-in
        // template or user-created) whose PERSISTED CONTRACT names reference
        // files as the (primary or exclusive) source activates full doc-grounded
        // behavior.
        //
        // FIX (2026-07-15): the previous gate `hasCustomPrompt && documentGrounded
        // && hasReferenceFiles` neutralized doc-grounded isolation on freshly-
        // created Team-meet / Lecture / Sales / Recruiting modes before the user
        // had written any prompt AND before any reference files were uploaded —
        // leaving Hindsight, OKF Profile Cards, and JIT profile evidence all
        // reachable via the answer-type-driven sourceOwnership resolver. The
        // new gate keys purely on the PERSISTED CONTRACT AUTHORITY (the runtime
        // signal that already encodes the user's template-level intent via the
        // seed). Reference-file presence is no longer required: the user's
        // template-level intent to use reference files is honored the moment
        // the mode is created, before any upload happens.
        const documentGroundedCustomModeActive =
            sourceContract.sourceAuthority === 'reference_files_only'
            || sourceContract.sourceAuthority === 'reference_files_primary'
            || sourceContract.sourceAuthority === 'reference_files_plus_transcript';
        // Defect C (2026-08-01): strictness must be EXPLICIT. The template seed
        // stamps `reference_files_primary` with origin 'default_new_mode' on
        // every non-interview mode, so the authority-only test above classifies
        // a stock Team Meet/Lecture as a strict document-grounded custom mode.
        // See the field's doc comment on ActiveModeDocumentGroundingInfo.
        const strictDocumentGroundedActive =
            strictDocumentGroundedFromContract(sourceContract, hasReferenceFiles);
        return {
            isCustom: custom,
            hasReferenceFiles,
            documentGrounded,
            documentGroundedCustomModeActive,
            strictDocumentGroundedActive,
            modeId: mode.id,
            modeName: mode.name,
            hasCustomPrompt,
            sourceContract,
        };
    }

    public buildRetrievedActiveModeContextBlock(query: string, transcript?: string, tokenBudget?: number, answerType?: AnswerType, excludeCustomContext?: boolean, pinnedModeId?: string, retrievalOptions?: ModeRetrievalOptions): string {
        // Fail-closed on an empty query (HDFC leak, 2026-08-18): reference
        // admission is pool-relative, so a queryless retrieval returns
        // whichever chunk scores best against nothing — content the user never
        // asked about. Every legitimate caller derives a user-originated query
        // (retrievalQueryPolicy.ts) before reaching this choke point.
        if (!query?.trim()) return '';
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';

        const result = this.modeContextRetriever.retrieve(mode, this.getReferenceFiles(mode.id), {
            query,
            transcript,
            tokenBudget,
            answerType,
            excludeCustomContext,
            ...retrievalOptions,
        });

        // Side-channel the normalized top-score CONFIDENCE for this call
        // (2026-07-02) for DIAGNOSTICS only (surfaced by the debug
        // modes:build-retrieved-context IPC). NOTE: the document-grounded
        // false-refusal gate deliberately does NOT use this — retrieval score
        // proved unreliable there because the forced-doc-grounding section
        // boost inflates off-topic queries (an off-topic "FIFA World Cup?"
        // out-scored a genuine "research questions?" on the real thesis). The
        // gate uses OKF entity/title overlap instead (see ipcHandlers). Kept
        // because it's honest, cheap diagnostic data. Overwritten on every
        // call; synchronous write (no await), so no cross-question clobber.
        this.lastRetrievalConfidence = result.topScoreConfidence ?? 0;

        return result.formattedContext;
    }

    /** Normalized [0,1] retrieval confidence from the most recent
     *  buildRetrievedActiveModeContextBlock call (0 if it retrieved nothing).
     *  DIAGNOSTICS only — NOT used by the false-refusal gate (see setter). */
    public getLastRetrievalConfidence(): number {
        return this.lastRetrievalConfidence;
    }

    /**
     * Evidence-execution-repair (2026-07-12): raw hybrid-retrieval passthrough
     * for EvidenceResolver. Returns the STRUCTURED HybridContext (chunks +
     * per-chunk scores), not the formatted string the other wrappers below
     * build — EvidenceResolver needs typed items, not prose. CRITICAL: this
     * delegates to `this.modeContextRetriever`, the SAME shared instance
     * `main.ts` wires with `setSharedEmbeddingPipeline()` at RAG-manager init.
     * A caller that constructs its own `new ModeContextRetriever()` gets an
     * instance whose `_sharedEmbeddingPipeline` is permanently null — every
     * `retrieveHybrid()` call on it then hits the `!ensureHybridRetriever()`
     * guard and returns `{ chunks: [], usedFallback: true }` even when the
     * mode's files are genuinely indexed and ready, which is exactly the bug
     * this passthrough exists to prevent a future caller from reintroducing.
     */
    /** Corpus arbitration pass-through — see ModeHybridRetriever.probeAnchors. */
    public probeReferenceAnchors(_mode: Mode, files: ModeReferenceFile[], question: string): boolean {
        if (!question?.trim() || !files?.length) return false;
        return this.modeContextRetriever.probeReferenceAnchors(files, question);
    }

    public async retrieveHybridRaw(mode: Mode, files: ModeReferenceFile[], options: RetrieveOptions): Promise<HybridContext> {
        // Fail-closed on an empty query — same choke-point rule as the
        // buildRetrievedActiveModeContextBlock* twins; see retrievalQueryPolicy.ts.
        if (!options?.query?.trim()) {
            return { formattedContext: '', chunks: [], usedFallback: true, usedHybrid: false };
        }
        return this.modeContextRetriever.retrieveHybrid(mode, files, options);
    }

    /**
     * Phase 4 — async hybrid retrieval (FTS + vector + dedupe + lexical fallback).
     * Callers in async paths (WhatToAnswerLLM, LLMHelper paths) should prefer
     * this. If hybrid throws (DB missing, embedding provider unavailable),
     * we fall back to the existing sync lexical path so the answer flow
     * never breaks. Telemetry distinguishes hybrid hits from lexical fallback.
     */
    public async buildRetrievedActiveModeContextBlockHybrid(query: string, transcript?: string, tokenBudget?: number, answerType?: AnswerType, excludeCustomContext?: boolean, pinnedModeId?: string, allowRerank?: boolean, retrievalOptions?: ModeRetrievalOptions): Promise<string> {
        // Fail-closed on an empty query — same choke-point rule (and reason)
        // as the sync twin above; see retrievalQueryPolicy.ts.
        if (!query?.trim()) return '';
        const mode = this.resolveMode(pinnedModeId);
        if (!mode) return '';
        const files = this.getReferenceFiles(mode.id);

        // Forced document grounding (audit 2026-06-27): run HYBRID retrieval
        // first (semantic + lexical with cross-encoder rerank), and if the
        // hybrid path returns nothing usable (no embedder, no chunks, used
        // fallback), merge the lexical document-identity block on top. This
        // gives document-grounded custom modes the precision of semantic
        // retrieval while preserving the compact identity block for broad
        // questions like "what is this about?" — the previous code
        // unconditionally routed to the sync path here, missing the entire
        // semantic ranking benefit.
        if (retrievalOptions?.forceDocumentGrounding) {
            try {
                const hybridResult = await this.modeContextRetriever.retrieveHybrid(
                    mode, files, {
                        query,
                        transcript,
                        tokenBudget,
                        answerType,
                        excludeCustomContext,
                        allowRerank,
                        forceDocumentGrounding: true,
                        followUpReferentHint: retrievalOptions?.followUpReferentHint,
                        rerankSurface: retrievalOptions?.rerankSurface,
                        rerankDeadlineMs: retrievalOptions?.rerankDeadlineMs,
                        rerankPoolMultiplier: retrievalOptions?.rerankPoolMultiplier,
                        ...(retrievalOptions?.relaxed ? { topK: retrievalOptions.topK, tokenBudget: tokenBudget ?? 5200 } : {}),
                    },
                );
                diagLog('ModesManager hybrid-first branch', {
                    query,
                    usedFallback: hybridResult?.usedFallback,
                    usedHybrid: hybridResult?.usedHybrid,
                    hasContext: !!hybridResult?.formattedContext,
                    tookHybrid: !!(hybridResult && !hybridResult.usedFallback && hybridResult.formattedContext),
                });
                if (hybridResult && !hybridResult.usedFallback && hybridResult.formattedContext) {
                    return hybridResult.formattedContext;
                }
                // Hybrid unavailable — fall back to the legacy lexical scorer
                // (identity block included). Said plainly (F-ACC-06, 2026-11-13):
                // this block is the legacy scorer's, not a hybrid one.
                console.info(`[ModesManager] document-grounded retrieval is lexical-only this turn (${hybridResult?.degradedReason ?? 'no semantic arm'}); using the legacy lexical block`);
                return this.buildRetrievedActiveModeContextBlock(
                    query, transcript, tokenBudget, answerType, excludeCustomContext, pinnedModeId, retrievalOptions,
                );
            } catch (err) {
                // Don't let a hybrid outage block a document-grounded answer.
                console.warn('[ModesManager] hybrid forceDocumentGrounding failed, falling back to lexical:', (err as { message?: string })?.message);
                return this.buildRetrievedActiveModeContextBlock(
                    query, transcript, tokenBudget, answerType, excludeCustomContext, pinnedModeId, retrievalOptions,
                );
            }
        }

        // Telemetry: rag_query / rag_hit / rag_miss / rag_lexical_fallback.
        let usedHybrid = false;
        let usedFallback = false;
        let chunkCount = 0;
        try {
            const { telemetryService } = require('./telemetry/TelemetryService');
            telemetryService.track({
                name: 'rag_query',
                modeId: mode.id,
                properties: { modeTemplateType: mode.templateType, fileCount: files.length, hasTranscript: Boolean(transcript) },
            });
        } catch { /* non-fatal */ }

        try {
            const result = await this.modeContextRetriever.retrieveHybrid(mode, files, {
                query,
                transcript,
                tokenBudget,
                answerType,
                allowRerank,
                ...retrievalOptions,
            });
            usedHybrid = result.usedHybrid;
            usedFallback = result.usedFallback;
            chunkCount = result.chunks?.length ?? 0;
            if (result.formattedContext) {
                try {
                    const { telemetryService } = require('./telemetry/TelemetryService');
                    telemetryService.track({
                        name: usedHybrid ? 'rag_hit' : 'rag_lexical_fallback',
                        modeId: mode.id,
                        properties: { chunkCount, modeTemplateType: mode.templateType },
                    });
                } catch { /* non-fatal */ }
                return result.formattedContext;
            }
            // Empty hybrid result — fall through to lexical so we still try.
        } catch (err) {
            console.warn('[ModesManager] hybrid retrieval failed, falling back to lexical:', (err as Error)?.message);
        }

        const lexical = this.buildRetrievedActiveModeContextBlock(query, transcript, tokenBudget, answerType, excludeCustomContext, pinnedModeId, retrievalOptions);
        try {
            const { telemetryService } = require('./telemetry/TelemetryService');
            telemetryService.track({
                name: lexical ? 'rag_lexical_fallback' : 'rag_miss',
                modeId: mode.id,
                properties: { modeTemplateType: mode.templateType, fileCount: files.length },
            });
        } catch { /* non-fatal */ }
        return lexical;
    }

    /**
     * Phase 5 — OKF-augmented mode context block.
     *
     * Wraps `modeContextBlock` (already produced by `buildRetrievedActiveModeContextBlock*`)
     * with OKF Knowledge Cards + graph hints when:
     *   1. `okfHybridRetrieval` flag is on, AND
     *   2. the active mode has at least one reference file with a generated OKF pack.
     *
     * Returns the raw `modeContextBlock` unchanged when any condition fails — additive,
     * never destructive. Used by both the manual `gemini-chat-stream` path and the WTA
     * path (`WhatToAnswerLLM.generateStream`) so synthesis-question recovery reaches
     * every caller, not just the manual path.
     *
     * Mirrors the block in `LLMHelper.ts:4640-4704` so the behaviour stays in lockstep;
     * this is the canonical home for the logic.
     */
    public buildOkfAugmentedContextBlock(modeContextBlock: string, query: string, pinnedModeId?: string): string {
        if (!modeContextBlock || !query) return modeContextBlock;
        try {
            const { isOkfHybridRetrievalEnabled, isOkfGraphExpansionEnabled } = require('../intelligence/intelligenceFlags');
            if (!isOkfHybridRetrievalEnabled()) return modeContextBlock;
            const { classifyQuestion } = require('./knowledge/QuestionClassifier');
            const { queryOkfCards } = require('./knowledge/OkfRetriever');
            const { formatCardsForPrompt, buildOkfEvidenceBlock } = require('./knowledge/OkfPromptFormatter');
            const mode = this.resolveMode(pinnedModeId);
            if (!mode) return modeContextBlock;
            const files = this.getReferenceFiles(mode.id) || [];
            if (files.length === 0) return modeContextBlock;
            const { KnowledgeManager } = require('./knowledge/KnowledgeManager');
            const km = KnowledgeManager.getInstance();
            const classification = classifyQuestion(query);
            const allScoredCards: any[] = [];
            const packsForGraphExpansion: any[] = [];
            for (const file of files) {
                const pack = km.getPackForFile(file.id);
                if (!pack || pack.cards.length === 0) continue;
                const scored = queryOkfCards(pack, query, classification, { topN: 6, fileId: file.id });
                allScoredCards.push(...scored);
                packsForGraphExpansion.push(pack);
            }
            if (allScoredCards.length === 0) return modeContextBlock;
            allScoredCards.sort((a: any, b: any) => b.score - a.score);
            const topCards = allScoredCards.slice(0, 6);
            const cardsBlock = formatCardsForPrompt(topCards);
            let graphHints = '';
            try {
                if (isOkfGraphExpansionEnabled() && classification.targetEntities && classification.targetEntities.length > 0) {
                    const { resolveStartNodeIds, expandGraph, formatGraphHintsForPrompt } = require('./knowledge/GraphRetriever');
                    const allHints: any[] = [];
                    for (const pack of packsForGraphExpansion) {
                        const startIds = resolveStartNodeIds(pack, classification.targetEntities);
                        if (startIds.length === 0) continue;
                        allHints.push(...expandGraph(pack, startIds, 2));
                    }
                    graphHints = formatGraphHintsForPrompt(allHints);
                }
            } catch (_graphErr: any) {
                console.warn('[ModesManager] OKF graph expansion skipped (non-fatal):', _graphErr?.message);
            }
            const combinedCardsBlock = graphHints ? `${cardsBlock}\n\n${graphHints}` : cardsBlock;
            return buildOkfEvidenceBlock({ cardsBlock: combinedCardsBlock, rawChunkText: modeContextBlock });
        } catch (_okfErr: any) {
            console.warn('[ModesManager] OKF augmentation skipped (non-fatal):', _okfErr?.message);
            return modeContextBlock;
        }
    }

    /**
     * Phase 6 — summary-safe context block for post-call summarization.
     *
     * Includes the mode's `customContext` (low-token, user-authored, trusted) plus
     * up to a small budget of *retrieved* reference snippets. Never returns full
     * raw reference file bodies, even when retrieval misses — that data path is
     * covered by `buildActiveModeContextBlock()` and remains legacy/supporting.
     *
     * Callers can opt out of the retrieved-snippets portion via
     * `options.includeReferenceSnippets = false` to honor the
     * `reference_files` provider data scope without losing mode customContext.
     */
    public buildSummarySafeModeContextBlock(
        modeId: string,
        options?: { query?: string; transcript?: string; tokenBudget?: number; includeReferenceSnippets?: boolean }
    ): string {
        const mode = this.getModes().find(m => m.id === modeId);
        if (!mode) return '';

        const parts: string[] = [];

        // Summary path is non-negotiation by nature — drop sensitive customContext
        // chunks (salary/pricing/strategy) so they can't land in a stored summary.
        const summaryCustom = dropSensitiveCustomContext(mode.customContext);
        if (summaryCustom) {
            parts.push(`<active_mode_custom_instructions format="json">\n${encodeModeContextPayload({ content: summaryCustom })}\n</active_mode_custom_instructions>`);
        }

        const includeReferenceSnippets = options?.includeReferenceSnippets !== false;
        if (includeReferenceSnippets) {
            try {
                const result = this.modeContextRetriever.retrieve(mode, this.getReferenceFiles(mode.id), {
                    query: options?.query ?? '',
                    transcript: options?.transcript ?? '',
                    tokenBudget: options?.tokenBudget ?? 1200,
                });
                if (result?.formattedContext) {
                    parts.push(result.formattedContext);
                }
            } catch (err) {
                console.warn('[ModesManager] summary-safe retrieval failed (non-fatal):', (err as Error)?.message);
            }
        }

        return parts.length > 0 ? '\n' + parts.join('\n\n') + '\n' : '';
    }

    public buildActiveModeContextBlock(): string {
        const mode = this.getActiveMode();
        if (!mode) return '';

        const parts: string[] = [];

        if (mode.customContext.trim()) {
            parts.push(`<active_mode_custom_instructions format="json">\n${encodeModeContextPayload({ content: mode.customContext.trim() })}\n</active_mode_custom_instructions>`);
        }

        const files = this.getReferenceFiles(mode.id);
        const MARKER = '[...truncated]';
        let totalChars = 0;

        for (const file of files) {
            const raw = file.content.trim();
            if (!raw) continue;

            const remaining = ModesManager.MAX_TOTAL_CHARS - totalChars;
            if (remaining <= 0) break;

            // Cap per-file. Only append the truncation marker when there's
            // headroom for the full marker — never emit a partial '[...truncat'.
            const fileCap = ModesManager.MAX_FILE_CHARS;
            let capped: string;
            if (raw.length > fileCap) {
                if (fileCap > MARKER.length + 1) {
                    capped = raw.slice(0, fileCap - MARKER.length - 1) + '\n' + MARKER;
                } else {
                    capped = raw.slice(0, fileCap);
                }
            } else {
                capped = raw;
            }

            // Apply the cross-file budget. If the slice would split the marker, drop it.
            let content: string;
            if (capped.length <= remaining) {
                content = capped;
            } else if (remaining >= MARKER.length + 1) {
                content = capped.slice(0, remaining - MARKER.length - 1) + '\n' + MARKER;
            } else {
                content = capped.slice(0, remaining);
            }

            const payload = encodeModeContextPayload({ fileName: file.fileName, content });
            parts.push(`<reference_file format="json">\n${payload}\n</reference_file>`);
            totalChars += content.length;
        }

        return parts.join('\n\n');
    }
}
