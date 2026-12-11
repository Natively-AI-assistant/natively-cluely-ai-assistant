// electron/llm/draftAheadGuard.ts
//
// RUNAWAY GUARD FOR ANSWERS DRAFTED AHEAD (quota-burn investigation 2026-12-11).
//
// Two triggers draft a full answer before anything is shown: the interim
// speculation (an interviewer partial that looks like a question) and the Auto
// Answer prefetch (a candidate the judge is still ruling on). Each draft re-sends
// the whole answer prompt, 8 to 13 thousand tokens, and counts against the
// user's AI quota whether or not it is shown. Measured on whole real meetings
// (server logs joined to the billing ledger): typical users never saw 58 to 77%
// of their answer calls, and in meetings where little was being asked the drafts
// ran on and on: one Windows user, 233 answer calls for 8 answers in an hour;
// one Mac user, 193 for 12. A paying customer's monthly 8M was gone in three
// meetings.
//
// The guard stops drafting ahead after MAX_UNSHOWN drafts in a row that no
// answer followed, until an answer is shown again (adopted draft, fresh answer
// or a manual press) or the engine resets. While it holds, nothing else
// changes: the judge still rules, and a real question is still answered, only
// without a head start (it starts when the judge says so, which is the judge's
// own time, about 0.4 to 1.1 s). In an interview where drafts keep being used
// it never engages.
//
// Simulated on nine real meetings at 6: 29% fewer AI tokens overall (68% for
// the runaway meeting, 21 to 44% for the 3.2.1 customer's, 0 to 19% for
// typical 3.3.1 users). Lower caps save more and delay more answers; 6 is
// where the guard stops typical meetings from noticing it.
//
// Pure. The same on macOS and Windows.

export const DRAFT_AHEAD_MAX_UNSHOWN = 6;

export class DraftAheadGuard {
    private unshown = 0;
    private holding = false;

    constructor(private readonly maxUnshown: number = DRAFT_AHEAD_MAX_UNSHOWN) {}

    /** Whether one more answer may be drafted before anything is shown. */
    canDraft(): boolean {
        return this.unshown < this.maxUnshown;
    }

    /**
     * A draft started. Returns true when this draft used the last allowance, so
     * the caller can log the hold once rather than on every refusal.
     */
    onDraftStarted(): boolean {
        this.unshown++;
        if (!this.holding && this.unshown >= this.maxUnshown) {
            this.holding = true;
            return true;
        }
        return false;
    }

    /** An answer reached the user: drafting ahead is paying off again. */
    onAnswerShown(): void {
        this.unshown = 0;
        this.holding = false;
    }

    /** A new meeting, or the engine was reset. */
    reset(): void {
        this.unshown = 0;
        this.holding = false;
    }

    /** For logs and tests. */
    get unshownDrafts(): number {
        return this.unshown;
    }
}
