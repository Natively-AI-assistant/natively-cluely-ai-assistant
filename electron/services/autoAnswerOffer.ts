// electron/services/autoAnswerOffer.ts
//
// The Auto Answer offer card after a purchase or the "own keys" choice
// (Evin 2026-12-13). Two kinds:
//
//   paid  a Natively API key or a Pro licence was just activated: the card
//         turns Auto Answer on (or keeps it on, for a buyer whose trial already
//         switched it on), with "share transcripts" ticked by default; the user
//         can untick it before the click. Already on: the box starts unticked
//         (Evin 2026-12-14), so "Keep it on" never starts sharing by itself.
//   free  the user chose their own AI keys ("Bring Your Own"): Auto Answer
//         needs transcript sharing, so the card asks for it; without sharing a
//         free user has no Auto Answer (autoAnswerAccess.ts).
//
// The kind is remembered in settings ('autoAnswerOfferPending') until the
// card's main button is pressed, the user says never, or the offer is moot
// (nothing left to offer). "Not now" keeps it; the card ledger spaces the next
// showing.
//
// CONSENT: sharing is recorded ONLY by the card's main button: the paid card
// with its box still ticked, or the free card (whose button IS "share and turn
// on"). The click names the card the user saw; when that is no longer the card
// to show, nothing is recorded. Closing, "not now", "never", a timeout or
// another card taking the slot record nothing. Training uploads have no delete
// route on the server.
//
// Pure; the same on macOS and Windows.

import { createHash } from 'node:crypto';

export type AutoAnswerOfferKind = 'paid' | 'free';

export type AutoAnswerOfferEvent = 'natively_key_activated' | 'pro_licence_activated' | 'own_keys_chosen';

export function offerForEvent(event: AutoAnswerOfferEvent): AutoAnswerOfferKind {
    return event === 'own_keys_chosen' ? 'free' : 'paid';
}

export interface OfferStateInput {
    pending: unknown;
    available: boolean;
    autoAnswerEnabled: boolean;
    access: { allowed: boolean; basis: string; uploads?: boolean };
    /**
     * Paid for real: a Pro licence, or the Natively key in use that the server accepted. Not a
     * running trial and not sharing (review 2026-12-14): the paid card goes only to a paying user.
     */
    paid: boolean;
}

/**
 * show: the card to show now. moot: nothing is left to offer, so the pending
 * offer can be forgotten. Neither: wait (a licence still being confirmed).
 */
export function offerState(s: OfferStateInput): { show: AutoAnswerOfferKind | null; moot: boolean } {
    if (s.pending !== 'paid' && s.pending !== 'free') return { show: null, moot: s.pending != null };
    if (!s.available) return { show: null, moot: false };
    if (s.pending === 'paid') {
        if (s.autoAnswerEnabled && s.access.uploads === true) return { show: null, moot: true };
        // The licence or the key not confirmed yet (or no longer paid): wait. A trial or sharing
        // does not count, so a key the server never accepted never shows the paid card.
        if (s.paid !== true || !s.access.allowed) return { show: null, moot: false };
        return { show: 'paid', moot: false };
    }
    // free: already allowed (sharing agreed, or paid after all): nothing to ask.
    if (s.access.allowed) return { show: null, moot: true };
    return { show: 'free', moot: false };
}

/** What the card's main button does. `shown` is the card the user saw; `current` the card to show now. */
export function acceptPlan(shown: unknown, current: AutoAnswerOfferKind | null, share: unknown):
    { ok: true; recordConsent: boolean; turnOn: true } | { ok: false; error: 'no_offer' | 'offer_changed' } {
    if (!current) return { ok: false, error: 'no_offer' };
    if (shown !== current) return { ok: false, error: 'offer_changed' };
    return { ok: true, recordConsent: current === 'free' ? true : share === true, turnOn: true };
}

// ── A Natively API key counts as paid for Auto Answer (Evin 2026-12-13) ──
// Plans without Pro leave no licence behind, so each key the server accepted
// is remembered by a fingerprint (never the key itself), and a refusal (401 or
// 403) forgets that key's. It counts only while it is the key IN USE (review
// 2026-12-14): an ended pack still saved as the held key, or a main key that
// is no longer the one in use, does not keep Auto Answer paid. The routine
// usage check asks about the key in use, so that answer stays fresh.
// Older versions kept one fingerprint as a string; it still reads.

export function keyFingerprint(key: string): string {
    return createHash('sha256').update(`natively-auto-answer:${key}`).digest('hex').slice(0, 24);
}

export const ACCEPTED_KEYS_KEPT = 4;

/** The remembered fingerprints, newest last. Accepts the old single-string form. */
export function acceptedFingerprints(marker: unknown): string[] {
    const list = typeof marker === 'string' ? [marker] : Array.isArray(marker) ? marker : [];
    return list.filter((f): f is string => typeof f === 'string' && /^[0-9a-f]{24}$/.test(f));
}

/** The marker after the server accepted this key: added (or moved to newest), at most ACCEPTED_KEYS_KEPT. */
export function withAcceptedKey(marker: unknown, key: string): string[] {
    const fp = keyFingerprint(key);
    return [...acceptedFingerprints(marker).filter((f) => f !== fp), fp].slice(-ACCEPTED_KEYS_KEPT);
}

/** The marker after the server refused this key: its fingerprint gone, the others kept. */
export function withoutAcceptedKey(marker: unknown, key: string): string[] {
    const fp = keyFingerprint(key);
    return acceptedFingerprints(marker).filter((f) => f !== fp);
}

/** The key in use was accepted by the server and not refused since. */
export function acceptedKeyCounts(marker: unknown, keyInUse: string | undefined | null): boolean {
    if (typeof keyInUse !== 'string' || keyInUse.length === 0) return false;
    return acceptedFingerprints(marker).includes(keyFingerprint(keyInUse));
}
