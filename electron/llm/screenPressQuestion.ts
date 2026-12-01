// electron/llm/screenPressQuestion.ts
//
// What a What to Answer press must NOT take as its question when it shows the
// screen. Two cases, both from 2026-12-02.
//
// 1. A LINE TYPED INTO CHAT
//
// 2026-12-02: "what is an api" was typed into chat and answered there. Seven
// seconds later a What to Answer press on a screenshot of an email answered
// "what is an api" again.
//
// Typed chat is echoed into the transcript as a user line (origin
// 'manual_chat'), and the press carried no question of its own. With no
// interviewer line in the session, the press's fallbacks (the latest utterance
// from anyone; the user's own newer question) took the typed line, and the
// prompt asked it as the question with the screenshot as evidence beside it.
//
// A typed line already got its reply in chat. On a press that shows the screen
// (a screenshot, a screen read, a captured page) the screen is the subject, so
// the typed line is not this press's question. A press with nothing to look at
// keeps the typed line: it is the only thing there is to answer.

//
// 2. A SPOKEN QUESTION THAT WAS ALREADY ANSWERED
//
// The other party asked "what is an api" aloud and a press answered it. A
// press on a screenshot of the same email then answered "what is an api" a
// second time (3 of 3 on the dispatched prompt), because the latest
// interviewer line is the question however old its answer is. A question that
// has its answer gives way to an image the user attached to this press
// (owner's decision). The line stays in the transcript the model reads, so a
// screenshot that IS about it is still answered about it. Only what the user
// attached counts: a screen read, a page attached automatically, or the
// formula images main adds for a captured page (#645) can ride on any press,
// including one made to hear the answer again.

export interface PressTurn {
    role: string;
    /** A user line typed to the assistant, not said (SessionTracker.ContextItem.typed). */
    typed?: boolean;
    text?: unknown;
    timestamp?: number;
}

/** True for a line a What to Answer press must not take as its question. */
export function isTypedLineOnScreenPress(turn: PressTurn | null | undefined, pressShowsScreen: boolean): boolean {
    return pressShowsScreen && turn?.role === 'user' && turn.typed === true;
}

/**
 * True when the spoken question this press would answer already has an answer.
 *
 * `question` is what the press chose: the extractor's line (the other party's
 * latest line that is not a greeting, joined with the lines it continues) or
 * the user's own. Its line is the latest spoken one whose text is part of it,
 * so "okay, thanks" said after the answer does not hide that the question was
 * answered. It is answered when an assistant turn written before `before`
 * follows it. `before` is when the press was made: a retry of the same press
 * (the cropped-screenshot retry of a refusal) must not count the first
 * attempt's answer. The reply to a line typed into chat answers that line, not
 * the spoken one. A question whose line is not found is not called answered.
 */
export function spokenQuestionWasAnswered(
    turns: ReadonlyArray<PressTurn>,
    opts: { question: string; before: number },
): boolean {
    const question = String(opts.question ?? '').trim();
    if (!question) return false;
    let asked = -1;
    for (let i = turns.length - 1; i >= 0; i--) {
        const t = turns[i];
        const text = String(t.text ?? '').trim();
        if (t.role !== 'assistant' && !t.typed && text && question.includes(text)) { asked = i; break; }
    }
    if (asked < 0) return false;
    for (let i = asked + 1; i < turns.length; i++) {
        const t = turns[i];
        if (t.role !== 'assistant' || !(Number(t.timestamp) < opts.before)) continue;
        const prev = turns[i - 1];
        if (prev.role === 'user' && prev.typed === true) continue;
        return true;
    }
    return false;
}

/**
 * What the résumé layer is asked when the spoken question gave way to a
 * screenshot (owner, 2026-12-02). The press then had no question, and the
 * résumé layer refuses an empty one: in Looking for work, with a résumé loaded,
 * a slide of the team's stack pressed after "why are you a good fit?" came back
 * as three generic questions to ask. The same press with the question kept tied
 * the candidate's own work to the slide.
 *
 * This is the app's own ask, never something said or typed, and never resolved
 * against the previous exchange: that would put the answered question back
 * ("how to phrase the answer to …"). No word of CODE_ASK_RE (orchestrator), which
 * would keep the whole résumé out.
 */
export const SCREEN_PRESS_ASK = 'Help me with what is on my screen right now: answer what it asks, or give me what to say about it.';

/**
 * The ask for this press, or '' when the press goes out as before: no question
 * gave way, the mode does not read the profile, the profile may not be read,
 * no document of it is handed over whole, or the press carries its own
 * instruction (a custom screenshot prompt, an accepted action card).
 *
 * Whole documents only (profile-retrieval-port profileWholeInfo): the ask names
 * nothing a search could match, so passages picked by it would be arbitrary.
 * The résumé layer's prompt also replaces the one that carries an instruction,
 * so the user's own words would be lost.
 */
export function screenPressLookupAsk(o: { gaveWay: boolean; profileMode: boolean; profileReadable: boolean; wholeProfileDocs: number; ownInstruction?: string | null }): string {
    if (String(o.ownInstruction ?? '').trim()) return '';
    return o.gaveWay && o.profileMode && o.profileReadable && o.wholeProfileDocs > 0 ? SCREEN_PRESS_ASK : '';
}
