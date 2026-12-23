// The word beside a saved Natively key in Settings › Plans & Billing. A key the
// server refuses stays saved, and after a restart it stood there as a green
// "Connected" (Windows check of issue #860, 2026-12-22).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyRefusedByServer, nextKeyCheck, savedKeyBadge } from '../apiPlans.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

test('a refusal the server names is a refused key', () => {
  for (const [status, error] of [[401, 'invalid_key_format'], [401, 'key_not_found'], [403, 'subscription_inactive'], [403, 'account_suspended']]) {
    assert.equal(keyRefusedByServer({ ok: false, status, error }), true, error);
  }
});

test('anything that says nothing about the key is not a refusal', () => {
  for (const answer of [
    null, undefined, { ok: true, plan: 'pro' },
    { ok: false, error: 'no_key' }, { ok: false, error: 'fetch failed' },
    { ok: false, status: 429, error: 'ip_blocked' }, { ok: false, status: 500, error: 'server_error' }, { ok: false, status: 503, error: 'request_failed' },
    // A proxy or firewall page: no error of ours in it (get-natively-usage fills in request_failed).
    { ok: false, status: 403, error: 'request_failed' }, { ok: false, status: 403 },
    // A free trial keeps a placeholder where the key goes; the server refuses its format.
    { ok: false, status: 401, error: 'invalid_key_format', placeholder_key: true },
    // An ended pack has its own words ("Heavy pack ended").
    { ok: false, status: 403, error: 'subscription_inactive', reason: 'pack_ended' },
  ]) assert.equal(keyRefusedByServer(answer), false, JSON.stringify(answer));
});

test('a refusal stands until the server takes the key, not until the network drops', () => {
  const refused = { ok: false, status: 401, error: 'key_not_found' }, offline = { ok: false, error: 'fetch failed' };
  assert.equal(nextKeyCheck(null, refused), 'refused');
  assert.equal(nextKeyCheck('answered', refused), 'refused');
  assert.equal(nextKeyCheck('refused', offline), 'refused');
  assert.equal(nextKeyCheck('refused', null), 'refused');
  assert.equal(nextKeyCheck('refused', { ok: true, plan: 'pro' }), 'answered');
  assert.equal(nextKeyCheck(null, offline), 'answered');
  assert.equal(nextKeyCheck(null, null), 'answered');
});

test('a refused key is never called connected', () => {
  assert.deepEqual(savedKeyBadge({ planLabel: null, packEnded: false, check: 'refused' }), { text: 'Not accepted', tone: 'warn' });
});

test('no answer yet is not called connected either', () => {
  assert.deepEqual(savedKeyBadge({ planLabel: null, packEnded: false, check: null }), { text: 'Checking…', tone: 'idle' });
});

test('everything else reads as before', () => {
  assert.deepEqual(savedKeyBadge({ planLabel: null, packEnded: false, check: 'answered' }), { text: 'Connected', tone: 'ok' });
  for (const check of [null, 'answered', 'refused']) {
    assert.deepEqual(savedKeyBadge({ planLabel: 'Pro', packEnded: false, check }), { text: 'Pro', tone: 'ok' });
    assert.deepEqual(savedKeyBadge({ planLabel: 'Heavy pack', packEnded: true, check }), { text: 'Heavy pack ended', tone: 'warn' });
    assert.deepEqual(savedKeyBadge({ planLabel: null, packEnded: true, check }), { text: 'Pack ended', tone: 'warn' });
  }
});

test('main says when the key it asked about is only the trial placeholder', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
  const handler = main.slice(main.indexOf("safeHandle('get-natively-usage'"));
  assert.match(handler.slice(0, handler.indexOf("safeHandle('", 20)), /key === TRIAL_SENTINEL_KEY \? \{ placeholder_key: true \} : \{\}/);
});

test('Settings draws the badge from this and hands it every answer', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/settings/NativelyApiSettings.tsx'), 'utf8');
  assert.match(src, /savedKeyBadge\(\{ planLabel, packEnded: !!keyPack\?\.ended, check: keyCheck \}\)/);
  assert.match(src, /setKeyCheck\(\(cur\) => nextKeyCheck\(cur, r\)\)/);
  assert.match(src, /setKeyCheck\(\(cur\) => nextKeyCheck\(cur, null\)\)/);
  assert.doesNotMatch(src, /planLabel \?\? 'Connected'/);
});

test('while a key is refused, Settings asks again when the saved keys change', () => {
  // The key card saves a new key over this page without `isSaved` changing: the
  // working key went on reading "Not accepted" (code review of PR 868, 2026-12-23).
  const src = fs.readFileSync(path.join(ROOT, 'src/components/settings/NativelyApiSettings.tsx'), 'utf8');
  const at = src.indexOf('onCredentialsChanged?.(');
  assert.ok(at > 0, 'it listens for the change');
  const effect = src.slice(src.lastIndexOf('useEffect(', at), src.indexOf('\n  }, [', at) + 60);
  assert.match(effect, /if \(!isSaved \|\| keyCheck !== 'refused'\) return;/, 'only while refused');
  assert.match(effect, /return window\.electronAPI\?\.onCredentialsChanged\?\.\(\(\) => \{ void fetchUsage\(\{ force: true, silent: true \}\); \}\);/, 'and stops listening afterwards');
  assert.match(effect, /\[isSaved, keyCheck, fetchUsage\]/);
});
