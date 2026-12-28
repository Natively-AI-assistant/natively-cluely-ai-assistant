// No Google Analytics while the app is undetectable (audit 2026-12-02).
//
// App.tsx called analytics.initAnalytics() on mount in every window, and only
// the launcher ever called setUndetectable, after an async IPC call. So the
// overlay, settings and model-selector windows loaded gtag.js and sent
// assistant_started / session_duration to Google in undetectable mode.
//
// Behavioural: the service runs against a fake window/document and the test
// counts the scripts it injects and the events it sends. No platform branch:
// undetectable mode means the same thing on macOS and Windows.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

let injected;
let events;
function freshDom() {
    injected = [];
    events = [];
    const storage = new Map();
    globalThis.window = globalThis;
    globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
    globalThis.document = {
        createElement: () => ({}),
        head: { appendChild: (el) => injected.push(el.src) },
    };
    delete globalThis.gtag;
    delete globalThis.dataLayer;
}

async function freshService() {
    freshDom();
    const mod = await import(`../analytics.service.ts?${Math.random()}`);
    // The service stores gtag calls in dataLayer; record the 'event' ones.
    const svc = mod.analytics;
    const wrap = () => {
        const real = globalThis.gtag;
        if (typeof real === 'function' && !real.__wrapped) {
            const w = (...args) => { if (args[0] === 'event') events.push(args[1]); return real(...args); };
            w.__wrapped = true;
            globalThis.gtag = w;
        }
    };
    return { svc, wrap };
}

beforeEach(() => { /* each test builds its own service */ });

test('an undetectable window never loads gtag.js and sends nothing', async () => {
    const { svc } = await freshService();
    const running = await svc.startAnalytics(async () => true);
    assert.equal(running, false);
    assert.deepEqual(injected, []);
    svc.trackAppOpen();
    svc.trackAssistantStart();
    assert.equal(typeof globalThis.gtag, 'undefined');
    assert.equal(globalThis['ga-disable-G-494RMJ2G6E'], true);
});

test('if the state cannot be read, analytics stays off (fails closed)', async () => {
    const { svc } = await freshService();
    assert.equal(await svc.startAnalytics(async () => { throw new Error('ipc down'); }), false);
    assert.equal(await svc.startAnalytics(undefined), false);
    assert.deepEqual(injected, []);
});

test('a detectable window starts analytics once', async () => {
    const { svc, wrap } = await freshService();
    assert.equal(await svc.startAnalytics(async () => false), true);
    assert.equal(injected.length, 1);
    assert.match(injected[0], /^https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=/);
    assert.equal(globalThis['ga-disable-G-494RMJ2G6E'], false);
    wrap();
    svc.trackPdfExported();
    assert.deepEqual(events, ['pdf_exported']);
});

test('switching to undetectable after start stops every event and sets GA opt-out', async () => {
    const { svc, wrap } = await freshService();
    await svc.startAnalytics(async () => false);
    wrap();
    svc.setUndetectable(true);
    svc.trackPdfExported();
    svc.trackAppClose();
    svc.trackAssistantStop();
    assert.deepEqual(events, []);
    assert.equal(globalThis['ga-disable-G-494RMJ2G6E'], true);
});

test('the launcher and the overlay start analytics through startAnalytics with the undetectable state', () => {
    const read = (f) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8');
    const app = read('hooks/useAnalyticsSession.ts');
    for (const [root, window] of [['App.tsx', 'launcher'], ['OverlayRoot.tsx', 'overlay']]) {
        assert.ok(read(root).includes(`useAnalyticsSession('${window}')`), root);
        assert.ok(!/analytics\.initAnalytics\(/.test(read(root)), `the old unconditional init is back in ${root}`);
    }
    assert.match(app, /analytics\.startAnalytics\(window\.electronAPI\?\.getUndetectable, window\.electronAPI\?\.getUsageStatistics\)/);
    assert.match(app, /onUndetectableChanged\?\.\(\(undetectable\) => \{\s*analytics\.setUndetectable\(undetectable\);/);
});
