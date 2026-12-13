// electron/services/autoAnswerTrialDefault.ts
//
// During the free trial Auto Answer is on (Evin 2026-12-13), unless the user
// switched it themselves. The only writer of the 'autoAnswerEnabled' setting
// is the user's own toggle (set-auto-answer-enabled), so a profile that never
// touched it reads undefined, and a stored false is the user's choice.
//
// Turned on once: the write stores true, so later launches see a value and
// leave it alone, and the user can switch it off like any other setting.
// Pure; the same on macOS and Windows.

export interface TrialDefaultInput {
    /** settings.get('autoAnswerEnabled'): undefined when the user never touched it. */
    stored: boolean | undefined;
    /** An unexpired free trial (proAccess.trialTimeIsUp() is false). */
    trialActive: boolean;
    /** Auto Answer is part of this build (the premium submodule is present). */
    available: boolean;
}

export function trialTurnsAutoAnswerOn(input: TrialDefaultInput): boolean {
    return input.available && input.trialActive && input.stored === undefined;
}
