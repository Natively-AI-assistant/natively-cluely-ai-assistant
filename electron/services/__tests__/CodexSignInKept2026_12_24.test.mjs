// electron/services/__tests__/CodexSignInKept2026_12_24.test.mjs
//
// Review 2026-12-24, the ChatGPT (Codex) sign-in:
//   - it was cleared 8 days after the last token exchange without trying a
//     refresh. ChatGPT's access token lives 10 days, so nothing had refreshed it
//     by then: everyone was signed out after 8 days, with daily use too.
//   - signing out while a refresh was out signed the user in again.
//   - a sign-in nobody finished never ended: after 5 minutes the message came,
//     but the call from Settings stayed open.
//   - an overload in the middle of an answer sent the request again after text
//     was shown, and the answer started over behind it.
// No request leaves the machine; no platform branch in any of this.

import { test, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.env.CODEX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-codex-kept-'));
const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron/services', p);

const electronPath = require.resolve('electron');
const opened = [];
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    app: { isReady: () => true, getPath: () => os.tmpdir(), getVersion: () => '0.0.0-test' },
    safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: async (url) => { opened.push(url); } },
  },
};

const DAY = 24 * 60 * 60 * 1000;
const SLOT = '__nativelyCredentialsManagerV1__';
let stored = null;
globalThis[SLOT] = {
  getCodexOAuthTokens: () => stored,
  setCodexOAuthTokens: (t) => { stored = t; },
  clearCodexOAuthTokens: () => { stored = null; },
  getDisabledProviders: () => [],
};
const { CodexOAuthService } = require(dist('CodexOAuthService.js'));
const { CodexCliService } = require(dist('CodexCliService.js'));
const oauth = CodexOAuthService.getInstance();
const realFetch = globalThis.fetch;
let events = [];
oauth.on('login:failed', (e) => events.push(`failed: ${e?.message}`));
oauth.on('signed-out', () => events.push('signed-out'));
after(() => { globalThis.fetch = realFetch; delete globalThis[SLOT]; });

const signedInDaysAgo = (days) => {
  const at = Date.now() - days * DAY;
  stored = { accessToken: 'AT1', refreshToken: 'RT1', lastRefreshAt: at, expiresAt: at + 10 * DAY, email: 'me@example.com' };
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const settled = () => new Promise((r) => setTimeout(r, 20));
beforeEach(() => { oauth.__resetForTest(); stored = null; events = []; });

test('8 days after the sign-in the tokens are refreshed beside the request, and the sign-in stays', async () => {
  signedInDaysAgo(8.1);
  let refreshes = 0;
  globalThis.fetch = async () => { refreshes++; return json({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 864000 }); };
  assert.equal(await oauth.getAccessToken(), 'AT1', 'the token that still works answers at once');
  await settled();
  assert.equal(refreshes, 1);
  assert.equal(stored?.refreshToken, 'RT2', 'the rotated token is saved');
  assert.equal(await oauth.getAccessToken(), 'AT2');
  assert.equal(refreshes, 1);
  assert.deepEqual(events, []);
});

test('before that nothing is refreshed, and offline at 8 days costs nothing', async () => {
  let refreshes = 0;
  globalThis.fetch = async () => { refreshes++; throw new Error('offline'); };
  signedInDaysAgo(7.9);
  assert.equal(await oauth.getAccessToken(), 'AT1');
  assert.equal(refreshes, 0);
  signedInDaysAgo(8.1);
  assert.equal(await oauth.getAccessToken(), 'AT1');
  await settled();
  assert.equal(refreshes, 1);
  assert.equal(stored?.refreshToken, 'RT1');
  assert.deepEqual(events, []);
});

test('a refresh the server refuses for good still ends the sign-in', async () => {
  signedInDaysAgo(12);
  globalThis.fetch = async () => json({ error: 'invalid_grant' }, 401);
  assert.equal(await oauth.getAccessToken(), null);
  assert.equal(stored, null);
  assert.deepEqual(events, ['failed: Codex session expired. Please sign in again.']);
});

test('signing out while a refresh is out stays signed out', async () => {
  signedInDaysAgo(12);
  let answer;
  globalThis.fetch = () => new Promise((r) => { answer = r; });
  const asked = oauth.getAccessToken();
  await settled();
  oauth.signOut();
  answer(json({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 864000 }));
  assert.equal(await asked, null);
  assert.equal(stored, null, 'the refresh saved its tokens again');
  assert.equal(oauth.getStatus().signedIn, false);
});

test('a sign-in nobody finishes ends after 5 minutes, once', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const login = oauth.startLogin().then(() => 'signed in', (e) => e.message);
    // The browser opens once the local port is bound.
    for (let i = 0; i < 200 && opened.length === 0; i++) await new Promise((r) => setImmediate(r));
    assert.equal(opened.length, 1);
    mock.timers.tick(5 * 60 * 1000);
    const outcome = await Promise.race([login, (async () => { for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r)); return 'still open'; })()]);
    assert.equal(outcome, 'Codex login timed out (5 minutes).');
    assert.deepEqual(events, ['failed: Codex login timed out (5 minutes).']);
  } finally {
    mock.timers.reset();
  }
});

test('a token server that never answers ends the sign-in', async () => {
  const limit = AbortSignal.timeout;
  const limits = [];
  AbortSignal.timeout = (ms) => { limits.push(ms); return limit.call(AbortSignal, 20); };
  globalThis.fetch = (_url, init) => new Promise((_, refuse) => init?.signal?.addEventListener('abort', () => refuse(init.signal.reason)));
  try {
    opened.length = 0;
    const login = oauth.startLogin().then(() => 'signed in', (e) => e.message);
    for (let i = 0; i < 500 && opened.length === 0; i++) await new Promise((r) => setTimeout(r, 2));
    const asked = new URL(opened[0]);
    const back = new URL(asked.searchParams.get('redirect_uri'));
    back.search = new URLSearchParams({ code: 'c', state: asked.searchParams.get('state') });
    await realFetch(back);
    const outcome = await Promise.race([login, new Promise((r) => setTimeout(r, 1500, 'still open'))]);
    assert.match(outcome, /^Codex token exchange network error: /);
    assert.deepEqual(limits, [15_000]);
    assert.equal(stored, null);
  } finally {
    AbortSignal.timeout = limit;
  }
});

const sse = (...frames) => new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const OVERLOADED = { type: 'response.failed', response: { error: { message: 'Our servers are currently overloaded. Please try again later.' } } };
async function answerOf(responses) {
  signedInDaysAgo(1);
  let requests = 0;
  globalThis.fetch = async () => responses[Math.min(requests++, responses.length - 1)]();
  let text = '';
  let error = null;
  try {
    for await (const t of CodexCliService.stream('', { model: 'gpt-5.4', prompt: 'q', userPrompt: 'q', messages: [], timeoutMs: 20_000 })) text += t;
  } catch (e) { error = e; }
  return { text, requests, error };
}
const FULL = () => sse({ type: 'response.output_text.delta', delta: 'I led the migration to Kubernetes, and we halved the deploy time.' }, { type: 'response.completed' });

test('overloaded after text was shown: the answer is not started again behind it', async () => {
  const r = await answerOf([
    () => sse({ type: 'response.output_text.delta', delta: 'I led the migration to Kubernetes, ' }, OVERLOADED),
    FULL,
  ]);
  assert.equal(r.text, 'I led the migration to Kubernetes, ');
  assert.equal(r.requests, 1);
  assert.match(String(r.error?.message), /overloaded/);
});

test('overloaded before any text is still tried again', async () => {
  const r = await answerOf([() => sse(OVERLOADED), FULL]);
  assert.equal(r.error, null);
  assert.equal(r.text, 'I led the migration to Kubernetes, and we halved the deploy time.');
  assert.equal(r.requests, 2);
});
