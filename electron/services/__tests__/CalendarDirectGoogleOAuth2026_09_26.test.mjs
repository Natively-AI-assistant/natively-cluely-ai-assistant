// Calendar sync talks to Google directly (2026-09-26).
//
// The token exchange used to be proxied through natively-api, which since
// 2026-08-02 requires a paid x-natively-key the desktop never sent, so every
// connect ended in "exchange_failed status=401 auth_required" and every
// refresh silently disconnected. The app now runs the installed-app flow
// itself: a loopback redirect on 127.0.0.1, PKCE, and the token endpoint.
//
// These tests drive the REAL compiled CalendarManager: they catch the Google
// URL it opens, answer its loopback server the way Google's redirect would,
// and inspect the token request it sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const compiled = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services/CalendarManager.js');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLIENT_ID = 'test-desktop-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-desktop-secret';
const CALENDAR_LIST_URL = 'https://www.googleapis.com/calendar/v3/users/me/calendarList';
const EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
const LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const ALL_SCOPES = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile', EVENTS_SCOPE, LIST_SCOPE];

/** An id_token as Google's token endpoint returns it (the signature is not checked: it arrives over TLS from Google). */
function idToken(claims) {
    const part = (o) => b64url(Buffer.from(JSON.stringify(o)));
    return `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: 'https://accounts.google.com', sub: '1234', ...claims })}.c2ln`;
}

/**
 * A timed Google event starting `inMins` after tomorrow, lasting 30 minutes.
 * Past 24h on purpose: CalendarManager arms a real "starting soon" reminder
 * timer for anything within 24h, and that timer would hold the test process
 * open until it fired.
 */
// One clock for all: the same meeting made twice, a millisecond apart, would be two meetings.
const MADE_AT = Date.now();
function gEvent(id, inMins, extra = {}) {
    const start = new Date(MADE_AT + (25 * 60 + inMins) * 60_000);
    const end = new Date(start.getTime() + 30 * 60_000);
    return { id, summary: id, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, ...extra };
}

function b64url(buf) {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Loads a fresh CalendarManager against a stubbed electron + fetch. */
function setup({ tokenResponse, savedTokens, calendarList, eventsByCalendar, envOverrides = true } = {}) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-oauth-'));
    const opened = [];
    const fetchCalls = [];
    // Flip `net.offline` mid-test: Google's requests then fail the way fetch does with no network.
    const net = { offline: false };
    // Flip `storage.failing` mid-test: saving the tokens then throws the way a locked file does.
    const storage = { failing: false };
    const originalLoad = Module._load;
    const originalFetch = globalThis.fetch;
    const previousEnv = {
        id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
        secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
    };
    if (envOverrides) {
        process.env.GOOGLE_CALENDAR_CLIENT_ID = CLIENT_ID;
        process.env.GOOGLE_CALENDAR_CLIENT_SECRET = CLIENT_SECRET;
    } else {
        delete process.env.GOOGLE_CALENDAR_CLIENT_ID;
        delete process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
    }

    Module._load = function (request, ...args) {
        if (request === 'electron') return {
            app: { getPath: () => userData, isPackaged: false },
            safeStorage: {
                isEncryptionAvailable: () => true,
                encryptString: (s) => {
                    if (storage.failing) throw new Error('EPERM: operation not permitted, rename calendar_tokens.enc.tmp');
                    return Buffer.from(`enc:${s}`);
                },
                decryptString: (b) => b.toString().slice(4),
            },
            shell: { openExternal: async (u) => { opened.push(u); } },
            net: {},
            Notification: class { on() {} show() {} },
        };
        return originalLoad.call(this, request, ...args);
    };

    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        fetchCalls.push({ url: u, init });
        if (u === TOKEN_URL) {
            const r = typeof tokenResponse === 'function' ? tokenResponse(init) : tokenResponse;
            if (r instanceof Error) throw r;
            return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
        }
        if (net.offline && u.startsWith('https://www.googleapis.com/calendar/')) throw new TypeError('fetch failed');
        if (u.startsWith(CALENDAR_LIST_URL)) {
            const r = calendarList ?? { status: 200, body: { items: [{ id: 'me@example.com', primary: true, selected: true }] } };
            return new Response(JSON.stringify(r.body), { status: r.status });
        }
        const events = u.match(/^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/([^/]+)\/events\?/);
        if (events) {
            const id = decodeURIComponent(events[1]);
            const items = eventsByCalendar?.[id] ?? [];
            return new Response(JSON.stringify({ items }), { status: 200 });
        }
        throw new Error(`unexpected fetch ${u}`);
    };

    if (savedTokens) {
        fs.writeFileSync(path.join(userData, 'calendar_tokens.enc'), Buffer.from(`enc:${JSON.stringify(savedTokens)}`));
    }

    delete require.cache[require.resolve(compiled)];
    const { CalendarManager } = require(compiled);
    const cm = CalendarManager.getInstance();
    cm.init();

    const restore = async () => {
        // A test that fails mid-connect leaves the flow waiting on its loopback
        // server and 5-minute timeout, which holds the process open. Answer it
        // the way Google does when the user cancels, so it closes now.
        const pending = opened.at(-1);
        if (pending) {
            const auth = new URL(pending);
            await hitRedirect(auth.searchParams.get('redirect_uri'), { error: 'access_denied', state: auth.searchParams.get('state') }).catch(() => {});
        }
        Module._load = originalLoad;
        globalThis.fetch = originalFetch;
        for (const [k, v] of [['GOOGLE_CALENDAR_CLIENT_ID', previousEnv.id], ['GOOGLE_CALENDAR_CLIENT_SECRET', previousEnv.secret]]) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
        delete require.cache[require.resolve(compiled)];
    };
    return { cm, opened, fetchCalls, userData, net, storage, restore };
}

async function waitFor(predicate, ms = 3000) {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > ms) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, 10));
    }
}

/** Plays Google's redirect back to the app's loopback server. */
function hitRedirect(redirectUri, params) {
    const target = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
    return new Promise((resolve, reject) => {
        http.get(target, (res) => {
            let body = '';
            res.on('data', (d) => { body += d; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

test('connect: PKCE + state + 127.0.0.1 loopback, and the code goes straight to Google', async () => {
    const env = setup({ tokenResponse: { status: 200, body: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 } } });
    try {
        const flow = env.cm.startAuthFlow();
        await waitFor(() => env.opened.length === 1);
        const auth = new URL(env.opened[0]);

        assert.equal(auth.origin + auth.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
        assert.equal(auth.searchParams.get('client_id'), CLIENT_ID);
        assert.deepEqual(auth.searchParams.get('scope').split(' '), ALL_SCOPES,
            'identity + events + the calendar list, and nothing broader: calendar.readonly would also grant calendar settings and sharing, and calendar.calendars.readonly adds nothing a calendar-list entry lacks');
        assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
        assert.match(auth.searchParams.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/);
        const state = auth.searchParams.get('state');
        assert.ok(state && state.length >= 16, 'state must be a random value');
        const redirectUri = auth.searchParams.get('redirect_uri');
        assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+$/, 'Google\'s installed-app loopback form, not localhost');

        const page = await hitRedirect(redirectUri, { code: 'auth-code-1', state });
        await flow;
        assert.equal(page.status, 200);

        const tokenCalls = env.fetchCalls.filter((c) => c.url === TOKEN_URL);
        assert.equal(tokenCalls.length, 1);
        assert.equal(env.fetchCalls.some((c) => c.url.includes('natively.software')), false, 'natively-api is no longer in the path');
        const form = new URLSearchParams(String(tokenCalls[0].init.body));
        assert.equal(form.get('grant_type'), 'authorization_code');
        assert.equal(form.get('code'), 'auth-code-1');
        assert.equal(form.get('client_id'), CLIENT_ID);
        assert.equal(form.get('client_secret'), CLIENT_SECRET);
        assert.equal(form.get('redirect_uri'), redirectUri, 'must match the authorize request exactly');
        const verifier = form.get('code_verifier');
        assert.equal(b64url(crypto.createHash('sha256').update(verifier).digest()), auth.searchParams.get('code_challenge'));

        assert.equal(env.cm.getConnectionStatus().connected, true);
        const saved = fs.readFileSync(path.join(env.userData, 'calendar_tokens.enc')).toString();
        assert.match(saved, /"refreshToken":"rt-1"/);
    } finally {
        await env.restore();
    }
});

test('connect: a callback with the wrong state is refused and no code is exchanged', async () => {
    const env = setup({ tokenResponse: { status: 200, body: { access_token: 'x', expires_in: 3600 } } });
    try {
        const flow = env.cm.startAuthFlow();
        const settled = flow.then(() => 'resolved', (e) => e);
        await waitFor(() => env.opened.length === 1);
        const redirectUri = new URL(env.opened[0]).searchParams.get('redirect_uri');

        await hitRedirect(redirectUri, { code: 'stolen-code', state: 'forged' });
        const outcome = await settled;
        assert.ok(outcome instanceof Error, 'the flow must fail');
        assert.match(outcome.message, /state/i);
        assert.equal(env.fetchCalls.filter((c) => c.url === TOKEN_URL).length, 0);
        assert.equal(env.cm.getConnectionStatus().connected, false);
    } finally {
        await env.restore();
    }
});

test('connect: Google\'s error comes back as a readable failure', async () => {
    const env = setup({ tokenResponse: { status: 400, body: { error: 'invalid_client', error_description: 'The OAuth client was not found.' } } });
    try {
        const flow = env.cm.startAuthFlow();
        const settled = flow.then(() => 'resolved', (e) => e);
        await waitFor(() => env.opened.length === 1);
        const auth = new URL(env.opened[0]);
        await hitRedirect(auth.searchParams.get('redirect_uri'), { code: 'c', state: auth.searchParams.get('state') });
        const outcome = await settled;
        assert.ok(outcome instanceof Error);
        assert.equal(outcome.message, 'The OAuth client was not found.', 'Settings shows Google’s sentence, not a code and a status');
        assert.match(outcome.cause.message, /invalid_client.*HTTP 400/, 'the code and status stay with the error for the log');
        assert.equal(env.cm.getConnectionStatus().connected, false);
    } finally {
        await env.restore();
    }
});

test('refresh: goes to Google with the stored refresh token and the client credentials', async () => {
    const env = setup({
        savedTokens: { accessToken: 'old', refreshToken: 'rt-keep', expiryDate: Date.now() - 1000 },
        tokenResponse: { status: 200, body: { access_token: 'fresh', expires_in: 3600 } },
    });
    try {
        await env.cm.getUpcomingEvents(true);
        const tokenCalls = env.fetchCalls.filter((c) => c.url === TOKEN_URL);
        assert.ok(tokenCalls.length >= 1);
        const form = new URLSearchParams(String(tokenCalls.at(-1).init.body));
        assert.equal(form.get('grant_type'), 'refresh_token');
        assert.equal(form.get('refresh_token'), 'rt-keep');
        assert.equal(form.get('client_id'), CLIENT_ID);
        assert.equal(form.get('client_secret'), CLIENT_SECRET);
        assert.equal(env.fetchCalls.some((c) => c.url.includes('natively.software')), false);
        assert.equal(env.cm.getConnectionStatus().connected, true);
        const saved = fs.readFileSync(path.join(env.userData, 'calendar_tokens.enc')).toString();
        assert.match(saved, /"accessToken":"fresh"/);
        assert.match(saved, /"refreshToken":"rt-keep"/, 'Google omits refresh_token on refresh; the stored one is kept');
    } finally {
        await env.restore();
    }
});

test('refresh: a revoked grant disconnects and deletes the stored tokens', async () => {
    const env = setup({
        savedTokens: { accessToken: 'old', refreshToken: 'rt-revoked', expiryDate: Date.now() - 1000 },
        tokenResponse: { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } },
    });
    try {
        await env.cm.getUpcomingEvents(true);
        assert.equal(env.cm.getConnectionStatus().connected, false);
        assert.equal(fs.existsSync(path.join(env.userData, 'calendar_tokens.enc')), false);
    } finally {
        await env.restore();
    }
});

test('refresh: a network failure keeps the connection and the stored tokens', async () => {
    const env = setup({
        savedTokens: { accessToken: 'old', refreshToken: 'rt-keep', expiryDate: Date.now() - 1000 },
        tokenResponse: new TypeError('fetch failed'),
    });
    try {
        await env.cm.getUpcomingEvents(true);
        assert.equal(env.cm.getConnectionStatus().connected, true, 'an offline laptop must not lose its calendar');
        assert.equal(fs.existsSync(path.join(env.userData, 'calendar_tokens.enc')), true);
    } finally {
        await env.restore();
    }
});

/** Runs the connect flow to completion against the given token response. */
async function connect(env) {
    return (await connectWithPage(env)).outcome;
}

test('identity: the id_token names the connected account, and it survives a restart', async () => {
    const env = setup({ tokenResponse: { status: 200, body: {
        access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: ALL_SCOPES.join(' '),
        id_token: idToken({ email: 'evin@example.com', name: 'Evin John' }),
    } } });
    try {
        assert.equal(await connect(env), 'resolved');
        assert.deepEqual(env.cm.getConnectionStatus(), { connected: true, email: 'evin@example.com', name: 'Evin John' });

        // A fresh process reads the account back from the encrypted token file.
        delete require.cache[require.resolve(compiled)];
        const again = require(compiled).CalendarManager.getInstance();
        again.init();
        assert.equal(again.getConnectionStatus().email, 'evin@example.com');
    } finally {
        await env.restore();
    }
});

/** Runs the connect flow to completion and returns both the outcome and the callback page response. `redirect` is what Google sends back. */
async function connectWithPage(env, redirect = { code: 'c' }) {
    const flow = env.cm.startAuthFlow();
    const settled = flow.then(() => 'resolved', (e) => e);
    await waitFor(() => env.opened.length === 1);
    const auth = new URL(env.opened[0]);
    const page = await hitRedirect(auth.searchParams.get('redirect_uri'), { ...redirect, state: auth.searchParams.get('state') });
    const outcome = await settled;
    return { outcome, page };
}

test('granular consent: unticking event access fails the connect with a readable reason', async () => {
    const env = setup({ tokenResponse: { status: 200, body: {
        access_token: 'at', refresh_token: 'rt', expires_in: 3600,
        scope: ALL_SCOPES.filter((s) => s !== EVENTS_SCOPE).join(' '),
    } } });
    try {
        const { outcome, page } = await connectWithPage(env);
        assert.ok(outcome instanceof Error, 'connected without the one permission sync needs');
        assert.match(outcome.message, /calendar events/i);
        assert.match(page.body, /Natively needs access to your calendar events/);
        assert.doesNotMatch(page.body, /Google didn’t accept the sign-in code\. It may have expired\./);
        assert.equal(env.cm.getConnectionStatus().connected, false);
        assert.equal(fs.existsSync(path.join(env.userData, 'calendar_tokens.enc')), false, 'the useless grant is not stored');
    } finally {
        await env.restore();
    }
});

test('granular consent: broader calendar scopes (e.g. calendar.readonly) satisfy event access requirement', async () => {
    const env = setup({ tokenResponse: { status: 200, body: {
        access_token: 'at-broad', refresh_token: 'rt-broad', expires_in: 3600,
        scope: ['openid', 'https://www.googleapis.com/auth/calendar.readonly'].join(' '),
    } } });
    try {
        const outcome = await connect(env);
        assert.equal(outcome, 'resolved');
        assert.equal(env.cm.getConnectionStatus().connected, true);
    } finally {
        await env.restore();
    }
});

test('token endpoint: an error body in Google\'s API shape still answers the callback page and ends the flow', async () => {
    // A Google front end that is down answers { error: { code, message, status } }, not the OAuth { error: "…" } pair.
    const env = setup({ tokenResponse: { status: 503, body: {
        error: { code: 503, message: 'The service is currently unavailable.', status: 'UNAVAILABLE' },
    } } });
    try {
        const { outcome, page } = await connectWithPage(env);
        assert.ok(outcome instanceof Error, 'connected on a failed exchange');
        assert.equal(page.status, 200);
        assert.match(page.body, /Couldn’t sign in/);
        assert.match(page.body, /The service is currently unavailable\./, 'Google’s own sentence is the reason');
        assert.equal(outcome.message, 'The service is currently unavailable.', 'Settings says what the page says');
        assert.doesNotMatch(page.body, /\[object Object\]/);
        assert.equal(env.cm.getConnectionStatus().connected, false);
    } finally {
        await env.restore();
    }
});

test('token endpoint: with no answer from Google, the callback page words the failure instead of printing "fetch failed"', async () => {
    const env = setup({ tokenResponse: new TypeError('fetch failed') });
    try {
        const { outcome, page } = await connectWithPage(env);
        assert.ok(outcome instanceof Error, 'connected with no token');
        assert.match(page.body, /Natively couldn’t finish signing in\. Check your connection and try again\./);
        assert.doesNotMatch(page.body, /fetch failed/);
        assert.doesNotMatch(page.body, /sign-in code/, 'a network failure is not an expired code');
        assert.equal(outcome.message, 'Natively couldn’t finish signing in. Check your connection and try again.', 'Settings says what the page says');
        assert.equal(outcome.cause.message, 'fetch failed', 'the real failure stays with the error for the log');
        assert.equal(env.cm.getConnectionStatus().connected, false);
    } finally {
        await env.restore();
    }
});

test('connect: declining on Google\'s screen reaches Settings as a sentence, the same one the page shows', async () => {
    const env = setup({ tokenResponse: { status: 200, body: { access_token: 'x', expires_in: 3600 } } });
    try {
        const { outcome, page } = await connectWithPage(env, { error: 'access_denied' });
        assert.ok(outcome instanceof Error);
        assert.equal(outcome.message, 'Access was declined on the consent screen.');
        assert.match(page.body, /Access was declined on the consent screen\./);
        assert.equal(outcome.cause.message, 'access_denied');
        assert.equal(env.fetchCalls.filter((c) => c.url === TOKEN_URL).length, 0);
    } finally {
        await env.restore();
    }
});

test('token endpoint: an answer from Google with no reason in it is not blamed on the connection, and no code is shown', async () => {
    const env = setup({ tokenResponse: { status: 400, body: { error: 'unauthorized_client' } } });
    try {
        const { outcome, page } = await connectWithPage(env);
        assert.equal(outcome.message, 'Google couldn’t finish the sign-in. Try again in a minute.');
        assert.match(page.body, /Google couldn’t finish the sign-in\. Try again in a minute\./);
        assert.doesNotMatch(page.body, /unauthorized_client|Check your connection/);
        assert.match(outcome.cause.message, /unauthorized_client.*HTTP 400/, 'the code stays with the error for the log');
        assert.equal(env.cm.getConnectionStatus().connected, false);
    } finally {
        await env.restore();
    }
});

test('token endpoint: a 200 with no token in it is a failed sign-in, not a connected calendar that never syncs', async () => {
    const env = setup({ tokenResponse: { status: 200, body: {} } });
    try {
        const { outcome, page } = await connectWithPage(env);
        assert.ok(outcome instanceof Error, 'connected with no access token');
        assert.match(page.body, /Couldn’t sign in/);
        assert.equal(env.cm.getConnectionStatus().connected, false);
        assert.equal(fs.existsSync(path.join(env.userData, 'calendar_tokens.enc')), false);
    } finally {
        await env.restore();
    }
});

test('refresh: a 200 with no token in it keeps the connection and the stored tokens', async () => {
    const env = setup({
        savedTokens: { accessToken: 'old', refreshToken: 'rt-keep', expiryDate: Date.now() - 1000 },
        tokenResponse: { status: 200, body: {} },
    });
    try {
        await env.cm.getUpcomingEvents(true);
        assert.equal(env.cm.getConnectionStatus().connected, true);
        const saved = fs.readFileSync(path.join(env.userData, 'calendar_tokens.enc')).toString();
        assert.match(saved, /"accessToken":"old"/, 'the good tokens are not overwritten with an empty answer');
    } finally {
        await env.restore();
    }
});

test('token save: a save that fails does not turn a good sign-in into a failed one, and the next refresh saves', async () => {
    const env = setup({ tokenResponse: { status: 200, body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600 } } });
    const tokenFile = path.join(env.userData, 'calendar_tokens.enc');
    try {
        env.storage.failing = true;
        const { outcome, page } = await connectWithPage(env);
        assert.equal(outcome, 'resolved');
        assert.match(page.body, /Google Calendar connected/);
        assert.equal(env.cm.getConnectionStatus().connected, true);
        assert.equal(fs.existsSync(tokenFile), false);

        env.storage.failing = false;
        await env.cm.refreshAccessToken();
        assert.match(fs.readFileSync(tokenFile).toString(), /"refreshToken":"rt"/);
    } finally {
        await env.restore();
    }
});

test('events: merged from every calendar ticked in Google Calendar, soonest first, one copy per meeting', async () => {
    const shared = { iCalUID: 'standup@example.com' };
    const env = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000 },
        calendarList: { status: 200, body: { items: [
            { id: 'me@example.com', primary: true, selected: true },
            { id: 'work#team@group.calendar.google.com', selected: true },
            { id: 'unticked@group.calendar.google.com', selected: false },
            { id: 'gone@group.calendar.google.com', selected: true, deleted: true },
        ] } },
        eventsByCalendar: {
            'me@example.com': [gEvent('primary-later', 120), gEvent('standup', 30, shared)],
            'work#team@group.calendar.google.com': [gEvent('work-soonest', 10, { attendees: [{ email: ' Ana.Ruiz@Example.com ', displayName: 'Ana Ruiz' }, { email: 'me@example.com', self: true }] }), gEvent('standup', 30, shared)],
            'unticked@group.calendar.google.com': [gEvent('should-not-appear', 5)],
        },
    });
    try {
        const events = await env.cm.getUpcomingEvents(true);
        assert.deepEqual(events.map((e) => e.title), ['work-soonest', 'standup', 'primary-later']);
        // Gravatar by the SHA-256 of the trimmed, lowercased email; the
        // user's own entry (self) is not listed. Only the hash leaves the app.
        const hash = crypto.createHash('sha256').update('ana.ruiz@example.com').digest('hex');
        assert.deepEqual(events[0].attendees.map((a) => a.photoUrl), [`https://gravatar.com/avatar/${hash}?s=64&d=404`]);
        assert.equal(events[0].attendees[0].photoUrl.includes('example.com'), false, 'the address itself never goes to Gravatar');
        const fetched = env.fetchCalls.map((c) => c.url).filter((u) => u.includes('/events?'));
        assert.equal(fetched.some((u) => u.includes('unticked')), false, 'a calendar hidden in Google Calendar is not synced');
        assert.equal(fetched.some((u) => u.includes(encodeURIComponent('work#team@group.calendar.google.com'))), true, 'calendar ids are URL-encoded');
    } finally {
        await env.restore();
    }
});

test('events: every meeting an event links to, from any field, as keys; Join goes to the add-on link', async () => {
    const env = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000 },
        calendarList: { status: 200, body: { items: [{ id: 'me@example.com', primary: true, selected: true }] } },
        eventsByCalendar: { 'me@example.com': [
            // Zoom for Google Calendar puts its link in conferenceData, not the description.
            gEvent('zoom-addon', 10, {
                conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://us02web.zoom.us/j/81234567890?pwd=abc' }, { entryPointType: 'phone', uri: 'tel:+1-555-0100' }] },
                description: 'Backup room: <a href="https://meet.google.com/abc-defg-hij">here</a>',
            }),
            gEvent('teams-in-location', 20, { location: 'Microsoft Teams Meeting https://teams.microsoft.com/l/meetup-join/19%3ameeting_ABC123%40thread.v2/0?context=x' }),
            gEvent('meet', 30, { hangoutLink: 'https://meet.google.com/xyz-abcd-efg' }),
            gEvent('in-person', 40, { location: 'Room 4' }),
        ] },
    });
    try {
        const events = await env.cm.getUpcomingEvents(true);
        const by = Object.fromEntries(events.map((e) => [e.title, e]));
        assert.deepEqual(by['zoom-addon'].meetingKeys, ['zoom:81234567890', 'meet:abc-defg-hij']);
        assert.equal(by['zoom-addon'].link, 'https://us02web.zoom.us/j/81234567890?pwd=abc', 'Join keeps the passcode; the key never does');
        assert.deepEqual(by['teams-in-location'].meetingKeys, ['teams:19:meeting_ABC123@thread.v2']);
        assert.equal(by['teams-in-location'].link, 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_ABC123%40thread.v2/0?context=x');
        assert.deepEqual(by.meet.meetingKeys, ['meet:xyz-abcd-efg']);
        assert.equal(by['in-person'].meetingKeys, undefined);
        assert.equal(by['in-person'].link, undefined);
    } finally {
        await env.restore();
    }
});

test('events: without calendar-list access, sync falls back to the primary calendar', async () => {
    const env = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000 },
        calendarList: { status: 403, body: { error: { code: 403, message: 'Request had insufficient authentication scopes.' } } },
        eventsByCalendar: { primary: [gEvent('from-primary', 15)] },
    });
    try {
        const events = await env.cm.getUpcomingEvents(true);
        assert.deepEqual(events.map((e) => e.title), ['from-primary']);
    } finally {
        await env.restore();
    }
});

test('settings: the synced calendars are listed by name, primary first; without list access, just the primary', async () => {
    const env = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000, email: 'evin@example.com' },
        calendarList: { status: 200, body: { items: [
            { id: 'work@group.calendar.google.com', summary: 'Work', selected: true, backgroundColor: '#9fe1e7' },
            { id: 'evin@example.com', summary: 'evin@example.com', summaryOverride: 'Personal', primary: true, selected: true },
            { id: 'hidden@group.calendar.google.com', summary: 'Hidden', selected: false },
        ] } },
    });
    try {
        assert.deepEqual(await env.cm.getSyncedCalendars(), [
            { id: 'evin@example.com', name: 'Personal', primary: true },
            { id: 'work@group.calendar.google.com', name: 'Work', primary: false, color: '#9fe1e7' },
        ]);
    } finally {
        await env.restore();
    }

    const noList = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000, email: 'evin@example.com' },
        calendarList: { status: 403, body: {} },
    });
    try {
        assert.deepEqual(await noList.cm.getSyncedCalendars(), [{ id: 'primary', name: 'evin@example.com', primary: true }]);
    } finally {
        await noList.restore();
    }
});

test('offline: a failed fetch keeps the last week and calendars instead of an empty week (2026-09-27)', async () => {
    const env = setup({
        savedTokens: { accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + 3_600_000, email: 'evin@example.com' },
        calendarList: { status: 200, body: { items: [
            { id: 'evin@example.com', summary: 'Personal', primary: true, selected: true },
            { id: 'work@group.calendar.google.com', summary: 'Work', selected: true },
        ] } },
        eventsByCalendar: { 'evin@example.com': [gEvent('standup', 0)], 'work@group.calendar.google.com': [gEvent('review', 60)] },
    });
    try {
        assert.deepEqual((await env.cm.getUpcomingEvents(true)).map((e) => e.title), ['standup', 'review']);
        assert.equal(await env.cm.refreshState(), true, 'a refresh Google answered is fresh');
        const calendars = await env.cm.getSyncedCalendars();
        assert.equal(calendars.length, 2);

        env.net.offline = true;
        assert.deepEqual((await env.cm.getUpcomingEvents(true)).map((e) => e.title), ['standup', 'review'],
            'offline read as "Your next 7 days are clear" in Settings and the Launcher');
        assert.deepEqual(await env.cm.getSyncedCalendars(), calendars, 'offline shrank the list to the primary calendar');
        assert.equal(await env.cm.refreshState(), false, 'offline, Settings must not say "Up to date"');

        // Disconnecting forgets both.
        await env.cm.disconnect();
        assert.deepEqual(await env.cm.getUpcomingEvents(true), []);
        assert.deepEqual(await env.cm.getSyncedCalendars(), []);
    } finally {
        await env.restore();
    }
});

test('packaged build: with no env overrides, connect still opens Google with the committed client ID', async () => {
    // A packaged app never loads .env. Reading the ID from the environment is
    // how every release before 2026-09-26 shipped the "YOUR_CLIENT_ID_HERE"
    // placeholder and refused to connect.
    const env = setup({ envOverrides: false, tokenResponse: { status: 400, body: { error: 'invalid_grant' } } });
    try {
        const flow = env.cm.startAuthFlow();
        flow.catch(() => {});
        await waitFor(() => env.opened.length === 1);
        const clientId = new URL(env.opened[0]).searchParams.get('client_id');
        assert.match(clientId, /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
        assert.notEqual(clientId, CLIENT_ID, 'this must be the committed default, not the test override');
    } finally {
        await env.restore();
    }
});
