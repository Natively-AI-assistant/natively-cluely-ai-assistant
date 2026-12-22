// Opens a signed notice envelope. Pure JS: the signature check is injected
// (ctx.verify) so renderer code can import this module without node:crypto.
// Main-process code passes verifyEd25519 from ed25519Node.mjs.
//
// Trust rule: nothing the server sends is used unless it verifies against a
// public key shipped in the app. Every failure is returned, never thrown.
import { validatePayload } from './noticeSchema.mjs';
import { NOTICE_IMAGE_BASE } from './noticeKeys.mjs';

// Ed25519 signature = 64 bytes = 86 base64url characters, no padding.
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

// The rest of the url after the base must be exactly the name natively-api
// stores an upload under: `<sha256 hex>.<png|jpg|webp>` (jpeg is stored as jpg).
// So no slash, no percent escapes, no dot segments, no other file types.
const IMAGE_NAME_RE = /^[0-9a-f]{64}\.(png|jpg|webp)$/;
function imageUrlAllowed(url, base) {
  return typeof url === 'string' && url.startsWith(base) && IMAGE_NAME_RE.test(url.slice(base.length));
}

const fail = (error) => ({ ok: false, error });

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function nonEmptyString(v) {
  return typeof v === 'string' && v.length > 0;
}

/**
 * @param {unknown} envelope
 * @param {{ keys: { id: string, rank: number, x: string }[], revokedKeyIds: string[],
 *           verify: (x: string, data: string, sig: string) => boolean, maxSchema: number,
 *           imageBase?: string }} ctx
 *   imageBase: the one folder pictures may come from (noticeImageBase.mjs);
 *   NOTICE_IMAGE_BASE when absent. A packaged app always passes NOTICE_IMAGE_BASE.
 */
export function openEnvelope(envelope, ctx) {
  try {
    if (!isPlainObject(envelope)) return fail('shape');
    if (envelope.v !== 1) return fail('shape');
    const { key_id: keyId, payload: payloadText, sig } = envelope;
    if (!nonEmptyString(keyId) || !nonEmptyString(payloadText) || !nonEmptyString(sig)) return fail('shape');
    // The signature covers UTF-8 bytes; a string with lone surrogates would be
    // re-encoded lossily, so two different strings could share one signature.
    // No feature guard: if isWellFormed were missing this throws and fails closed ('internal').
    if (!payloadText.isWellFormed()) return fail('shape');

    if (!ctx || typeof ctx.verify !== 'function' || !Array.isArray(ctx.keys)) return fail('unknown_key');
    const revoked = Array.isArray(ctx.revokedKeyIds) ? ctx.revokedKeyIds : [];
    if (revoked.includes(keyId)) return fail('revoked_key');

    const keys = ctx.keys.filter(
      (k) => isPlainObject(k) && nonEmptyString(k.id) && nonEmptyString(k.x) && Number.isInteger(k.rank),
    );
    const key = keys.find((k) => k.id === keyId);
    if (!key) return fail('unknown_key');

    if (!SIG_RE.test(sig)) return fail('bad_signature');
    let verified = false;
    try {
      verified = ctx.verify(key.x, payloadText, sig) === true;
    } catch {
      verified = false;
    }
    if (!verified) return fail('bad_signature');

    // A valid signature by a higher rank retires every lower-ranked key, even
    // when the message itself then cannot be shown. `revokes` is therefore
    // returned on failures after this point, and only after them.
    const revokes = keys.filter((k) => k.rank < key.rank).map((k) => k.id);
    const failVerified = (error) => ({ ok: false, error, revokes });

    let parsed;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      return failVerified('bad_json');
    }
    // validatePayload returns its failures; anything it throws is unexpected,
    // but the signature has verified, so the revokes still apply.
    let checked;
    try {
      checked = validatePayload(parsed, { maxSchema: ctx.maxSchema });
    } catch {
      return failVerified('validate_internal');
    }
    if (!checked || checked.ok !== true) {
      return failVerified(checked && typeof checked.error === 'string' ? checked.error : 'invalid:payload');
    }
    const payload = checked.payload;
    const imageBase = typeof ctx.imageBase === 'string' && ctx.imageBase.length > 0 ? ctx.imageBase : NOTICE_IMAGE_BASE;
    for (const img of payload.images) {
      if (!imageUrlAllowed(img.url, imageBase)) return failVerified('image_origin');
    }
    return { ok: true, payload, keyId, revokes };
  } catch {
    return fail('internal');
  }
}
