// src/lib/notices/noticeImageBase.mjs
//
// Where notice pictures may come from. A packaged app: only NOTICE_IMAGE_BASE,
// always. A development run (unpackaged, the same gate as NATIVELY_NOTICES_URL)
// may point NATIVELY_NOTICES_IMAGE_BASE at another folder, such as the local
// mock server (scripts/notices/mockServer.mjs --images), so a demo can show a
// real picture without uploading it. Pure, no I/O, no platform branches.

import { NOTICE_IMAGE_BASE } from './noticeKeys.mjs';

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * A picture folder address the tools accept: https anywhere, or plain http on
 * this machine only. It must end with "/" (a picture's name is appended) and
 * carry no query, fragment or credentials.
 * @param {unknown} base
 * @returns {boolean}
 */
export function isAllowedImageBase(base) {
  if (typeof base !== 'string' || base.length === 0 || base.length > 300 || !base.endsWith('/')) return false;
  let u;
  try { u = new URL(base); } catch { return false; }
  if (u.href !== base || u.username || u.password || u.search || u.hash) return false;
  if (u.protocol === 'https:') return !!u.hostname;
  return u.protocol === 'http:' && LOOPBACK_HOSTS.includes(u.hostname);
}

/**
 * The picture folder this run trusts.
 * @param {{ packaged: boolean, env?: Record<string, string | undefined> }} opts
 * @returns {string}
 */
export function noticeImageBase({ packaged, env }) {
  if (packaged !== false) return NOTICE_IMAGE_BASE;
  const given = String(env?.NATIVELY_NOTICES_IMAGE_BASE ?? '').trim();
  return given && isAllowedImageBase(given) ? given : NOTICE_IMAGE_BASE;
}
