// Ed25519 sign/verify on node:crypto. Main process and scripts only: never
// import this from renderer code (the renderer-safe module is noticeEnvelope.mjs).
import crypto from 'node:crypto';

const X_RE = /^[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

/** @type {import('./noticeEnvelope.mjs').VerifyFn} */
export function verifyEd25519(publicKeyX, data, sigB64url) {
  try {
    if (typeof publicKeyX !== 'string' || typeof data !== 'string' || typeof sigB64url !== 'string') return false;
    if (!X_RE.test(publicKeyX) || !SIG_RE.test(sigB64url)) return false;
    const sig = Buffer.from(sigB64url, 'base64url');
    if (sig.length !== 64 || sig.toString('base64url') !== sigB64url) return false;
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyX }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(data, 'utf8'), key, sig) === true;
  } catch {
    return false;
  }
}

/** Signs UTF-8 bytes of `data`; returns a base64url signature. */
export function signEd25519(privateKeyPem, data) {
  const key = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, Buffer.from(data, 'utf8'), key).toString('base64url');
}
