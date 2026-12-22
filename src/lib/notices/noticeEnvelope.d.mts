import type { NoticePayload } from './noticeSchema.mjs';
import type { NoticeKeyEntry } from './noticeKeys.mjs';

export interface NoticeEnvelope {
  v: 1;
  key_id: string;
  /** JSON text. The signature covers its UTF-8 bytes. */
  payload: string;
  /** base64url Ed25519 signature */
  sig: string;
}

export type VerifyFn = (publicKeyX: string, data: string, sigB64url: string) => boolean;

export interface OpenEnvelopeContext {
  keys: readonly NoticeKeyEntry[];
  revokedKeyIds: readonly string[];
  verify: VerifyFn;
  maxSchema: number;
  /** The one folder pictures may come from; NOTICE_IMAGE_BASE when absent. */
  imageBase?: string;
}

export type OpenEnvelopeResult =
  | { ok: true; payload: NoticePayload; keyId: string; revokes: string[] }
  | {
      ok: false;
      error: 'shape' | 'unknown_key' | 'revoked_key' | 'bad_signature' | 'bad_json' | 'image_origin' | 'internal' | (string & {});
      /** Present only after the signature verified: lower-rank key ids to retire, even though the message cannot be shown. */
      revokes?: string[];
    };

export function openEnvelope(envelope: unknown, ctx: OpenEnvelopeContext): OpenEnvelopeResult;
