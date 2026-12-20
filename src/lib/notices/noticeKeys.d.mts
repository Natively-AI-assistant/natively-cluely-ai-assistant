export interface NoticeKeyEntry {
  id: string;
  /** 1 = current, 2 = next. A higher rank retires every lower rank. */
  rank: number;
  /** base64url raw 32-byte Ed25519 public key (JWK x) */
  x: string;
}
export const NOTICE_PUBLIC_KEYS: readonly NoticeKeyEntry[];
export const NOTICE_IMAGE_BASE: string;
