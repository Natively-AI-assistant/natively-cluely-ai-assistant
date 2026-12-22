import type { VerifyFn } from './noticeEnvelope.mjs';
export const verifyEd25519: VerifyFn;
export function signEd25519(privateKeyPem: string, data: string): string;
