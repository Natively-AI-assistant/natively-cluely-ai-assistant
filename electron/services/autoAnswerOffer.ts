// electron/services/autoAnswerOffer.ts
//
// The Auto Answer offer card after a purchase or the "own keys" choice
// (Evin 2026-12-13). Two kinds:
//
//   paid  a Natively API key or a Pro licence was just activated: the card
//         turns Auto Answer on (or keeps it on, for a buyer whose trial already
//         switched it on), with "share transcripts" ticked by default; the user
//         can untick it before the click.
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
        // Paid, but Pro (or the key) not confirmed yet: wait for it.
        if (!s.access.allowed) return { show: null, moot: false };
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
// Plans without Pro leave no licence behind, so an accepted key is remembered
// by a fingerprint (never the key itself) and counts while it is still the
// saved main or pack key.

export function keyFingerprint(key: string): string {
    return createHash('sha256').update(`natively-auto-answer:${key}`).digest('hex').slice(0, 24);
}

export function acceptedKeyCounts(marker: unknown, keys: ReadonlyArray<string | undefined | null>): boolean {
    if (typeof marker !== 'string' || marker.length !== 24) return false;
    return keys.some((k) => typeof k === 'string' && k.length > 0 && keyFingerprint(k) === marker);
}
