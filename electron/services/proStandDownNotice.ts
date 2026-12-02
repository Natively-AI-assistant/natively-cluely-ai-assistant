/**
 * What the app switched off when Pro went (2026-12-02).
 *
 * Without Pro or a trial, a Pro mode answers as General and the stand-down
 * clears it (ipcHandlers clearActiveModeOnLicenseLoss); a trial that runs out
 * also deletes the résumé and job description added during it
 * (wipeTrialProfileData). Both used to happen in silence: the overlay just
 * stopped showing the mode's name, and a user on their own AI keys never saw
 * the "Trial ended" card at all. Answers then ignored the résumé and the mode's
 * files with nothing saying why (3★ review 7f11d7b0, 2 Dec).
 *
 * This keeps one pending notice in the settings store until the user closes it
 * or Pro is back. The overlay shows it as a banner (NativelyInterface,
 * overlay/proStandDownCopy.mjs). Pure apart from the store it is handed, so
 * the same on macOS and Windows.
 */

export interface ProStandDownNotice {
    /** The Pro mode that was switched off; null when only trial data went. */
    modeName: string | null;
    /** A Pro pack's Pro paused because the AI, speech-to-text or both left
     *  Natively API (packProRule PackProBlock): the mode comes back when both
     *  are on it again (restorePackStandDown). Null for any other switch-off. */
    pack: ProStandDownPackBlock;
    /** The trial's end deleted these (wipeTrialProfileData). */
    removedResume: boolean;
    removedJd: boolean;
    /** When it was last updated (ms). */
    at: number;
}

export type ProStandDownPackBlock = 'ai' | 'stt' | 'both' | null;

export type ProStandDownPatch = {
    modeName?: string | null;
    pack?: ProStandDownPackBlock;
    removedResume?: boolean;
    removedJd?: boolean;
};

/** The settings store, or a stand-in for tests. */
export interface ProStandDownStore {
    get(key: 'proStandDownNotice'): unknown;
    set(key: 'proStandDownNotice', value: ProStandDownNotice | null): void;
}

const MODE_NAME_MAX = 80;

function cleanBlock(block: unknown): ProStandDownPackBlock {
    return block === 'ai' || block === 'stt' || block === 'both' ? block : null;
}

function cleanName(name: unknown): string | null {
    if (typeof name !== 'string') return null;
    const trimmed = name.replace(/\s+/g, ' ').trim();
    return trimmed ? trimmed.slice(0, MODE_NAME_MAX) : null;
}

/**
 * The notice after a new switch-off. A mode named now replaces the one before
 * (it is the one that was on), and its pack flag comes with it; what the trial
 * removed accumulates. Null when there is nothing to tell.
 */
export function mergeProStandDownNotice(
    prev: ProStandDownNotice | null | undefined,
    patch: ProStandDownPatch,
    now: number,
): ProStandDownNotice | null {
    const named = cleanName(patch.modeName);
    const modeName = named ?? prev?.modeName ?? null;
    const pack = named ? cleanBlock(patch.pack) : cleanBlock(prev?.pack);
    const removedResume = patch.removedResume === true || prev?.removedResume === true;
    const removedJd = patch.removedJd === true || prev?.removedJd === true;
    if (!modeName && !removedResume && !removedJd) return null;
    return { modeName, pack: modeName ? pack : null, removedResume, removedJd, at: now };
}

/** The stored notice, or null when there is none or it is not one. */
export function readProStandDownNotice(store: ProStandDownStore): ProStandDownNotice | null {
    try {
        const raw = store.get('proStandDownNotice') as Partial<ProStandDownNotice> | null | undefined;
        if (!raw || typeof raw !== 'object') return null;
        return mergeProStandDownNotice(null, {
            modeName: raw.modeName,
            pack: cleanBlock(raw.pack),
            removedResume: raw.removedResume === true,
            removedJd: raw.removedJd === true,
        }, typeof raw.at === 'number' ? raw.at : 0);
    } catch {
        return null;
    }
}

/** Adds a switch-off to the pending notice; returns the notice to show, or null. Never throws. */
export function recordProStandDown(store: ProStandDownStore, patch: ProStandDownPatch, now = Date.now()): ProStandDownNotice | null {
    try {
        const next = mergeProStandDownNotice(readProStandDownNotice(store), patch, now);
        if (next) store.set('proStandDownNotice', next);
        return next;
    } catch {
        return null;
    }
}

/** Closed by the user, or Pro is back. Never throws. */
export function clearProStandDownNotice(store: ProStandDownStore): void {
    try {
        if (store.get('proStandDownNotice') != null) store.set('proStandDownNotice', null);
    } catch { /* a notice, never a blocker */ }
}
