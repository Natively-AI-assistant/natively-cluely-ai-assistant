// The optional contact email on the review card (2026-12-17).
//
// A person with neither a Natively API key nor a Pro licence can leave an
// address so the owner can reply. The card, the main process and the server all
// use the same line for "an address": the server's own check (natively-api
// reviews.js normalizeEmail) is the one to match, or a review would be accepted
// here and its address dropped there.
//
// Shared by the renderer and the main process. Pure; no platform branch.

const MAX_LENGTH = 254;
const SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The address, trimmed, or null when it is empty or not one. Letter case is
 * kept; the server lower-cases it.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeContactEmail(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length === 0 || s.length > MAX_LENGTH) return null;
  return SHAPE.test(s) ? s : null;
}

/**
 * Something was typed and it is not an address (an empty box is not wrong).
 * @param {unknown} raw
 */
export function contactEmailLooksWrong(raw) {
  return typeof raw === 'string' && raw.trim().length > 0 && normalizeContactEmail(raw) === null;
}

/**
 * What review:get-identity-kind answered, or null for anything else (still
 * loading, failed, or an answer this build does not know).
 * @param {unknown} value
 * @returns {'key' | 'licence' | 'none' | null}
 */
export function asReviewIdentityKind(value) {
  return value === 'key' || value === 'licence' || value === 'none' ? value : null;
}

/**
 * The address to put in the review request: only when the card was showing the
 * field (the person has neither a key nor a licence) and it is an address.
 * Anything else is undefined, and the review goes without it.
 * @param {unknown} raw
 * @param {unknown} identityKind
 * @returns {string | undefined}
 */
export function contactEmailForSubmit(raw, identityKind) {
  if (identityKind !== 'none') return undefined;
  return normalizeContactEmail(raw) ?? undefined;
}
