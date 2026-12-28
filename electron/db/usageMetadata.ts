/*
 * ai_interactions.metadata_json, read and written in one place.
 *
 * It used to hold only a bare JSON array (a usage entry's `items`, or a
 * follow-up-questions answer array). An entry with screenshot previews needs a
 * second field, so those rows store an object: { items?, images? }. Rows without
 * previews keep the bare-array form, so everything already saved reads as before.
 *
 * `fromCode`: the answer itself, when `answer` is only the note that stands in for
 * one that quotes the user's local code (local-repo-text.ts). For the meeting's own
 * page. Whatever else reads a meeting (notes, exports, share links, AI) reads `answer`.
 */

const isPreviewUrl = (value: unknown): value is string =>
    typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(value);

/** The metadata_json to store for a usage entry, or null for none. */
export function encodeUsageMetadata(usage: { type?: string; answer?: unknown; items?: unknown; images?: unknown; fromCode?: unknown }): string | null {
    let items: unknown[] | undefined;
    if (Array.isArray(usage.items)) items = usage.items;
    else if (usage.type === 'followup_questions' && Array.isArray(usage.answer)) items = usage.answer;
    const images = Array.isArray(usage.images) ? usage.images.filter(isPreviewUrl) : [];
    const fromCode = typeof usage.fromCode === 'string' && usage.fromCode ? { fromCode: usage.fromCode } : undefined;
    if (images.length > 0 || fromCode) return JSON.stringify({ ...(items && { items }), ...(images.length > 0 && { images }), ...fromCode });
    return items ? JSON.stringify(items) : null;
}

/** Reads either form back. Anything unexpected yields no items and no images. */
export function decodeUsageMetadata(json: string | null | undefined): { items?: string[]; images?: string[]; fromCode?: string } {
    if (!json) return {};
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { return {}; }
    if (Array.isArray(parsed)) return { items: parsed };
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as { items?: unknown; images?: unknown; fromCode?: unknown };
    const out: { items?: string[]; images?: string[]; fromCode?: string } = {};
    if (typeof obj.fromCode === 'string') out.fromCode = obj.fromCode;
    if (Array.isArray(obj.items)) out.items = obj.items;
    if (Array.isArray(obj.images)) {
        const images = obj.images.filter(isPreviewUrl);
        if (images.length > 0) out.images = images;
    }
    return out;
}
