/**
 * Answers drafted ahead stop after a run nobody saw (quota-burn investigation
 * 2026-12-11). One Windows user's hour: 233 answer calls, 8 answers shown; a
 * paying customer's monthly 8M gone in three meetings. The guard holds both
 * speculative triggers after DRAFT_AHEAD_MAX_UNSHOWN unshown drafts and opens
 * again when an answer is shown or the engine resets. Engine tests use the
 * fake-LLM harness of SmallTalkNotDrafted2026_11_13 and count answer-sized
 * calls. No platform branch: the same on macOS and Windows.
 */
import { test, describe } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const { DraftAheadGuard, DRAFT_AHEAD_MAX_UNSHOWN } = await import(pathToFileURL(path.join(dist, 'llm/draftAheadGuard.js')).href);

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const ASKS = [
    'What port does the Orion ingest gateway listen on?',
    'How would you shard the orders table across regions?',
    'Why did you pick Kafka over a plain work queue there?',
    'How do you roll back a bad schema migration safely?',
    'What would you monitor first after launching the service?',
    'How do retries interact with the idempotency keys you described?',
    'Which part of that design would you change with twice the traffic?',
    'How did you measure the latency win you mentioned?',
    'What is the failure mode when the cache cluster goes away?',
];

describe('DraftAheadGuard (pure)', () => {
    test('allows the cap, then holds; reports the hold once', () => {
        const g = new DraftAheadGuard(3);
        const holds = [];
        for (let i = 0; i < 3; i++) { assert.equal(g.canDraft(), true); holds.push(g.onDraftStarted()); }
        assert.deepEqual(holds, [false, false, true]);
        assert.equal(g.canDraft(), false);
        assert.equal(g.unshownDrafts, 3);
    });

    test('a shown answer and a reset both reopen it', () => {
        const g = new DraftAheadGuard(1);
        g.onDraftStarted();
        assert.equal(g.canDraft(), false);
        g.onAnswerShown();
        assert.equal(g.canDraft(), true);
        assert.equal(g.onDraftStarted(), true, 'the next hold is reported again');
        g.reset();
        assert.equal(g.canDraft(), true);
    });

    test('the default cap is the simulated one', () => {
        assert.equal(DRAFT_AHEAD_MAX_UNSHOWN, 6);
    });
});

describe('engine', () => {
    async function makeEngine() {
        const { IntelligenceEngine } = await import(pathToFileURL(path.join(dist, 'IntelligenceEngine.js')).href);
        const { SessionTracker } = require(path.join(dist, 'SessionTracker.js'));
        const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, new SessionTracker());
        engine.lastTriggerTime = 0;
        let calls = 0;
        engine.whatToAnswerLLM = { async *generateStream() { calls += 1; yield 'Port 7443, behind the regional load balancer.'; } };
        return { engine, calls: () => calls };
    }

    async function prefetchAll(engine, asks) {
        for (const [i, ask] of asks.entries()) {
            engine.prefetchAutoAnswer(`1-q${i}`, ask);
            await settle();
        }
    }

    test('prefetch drafts stop at the cap when nothing is shown', async () => {
        const { engine, calls } = await makeEngine();
        await prefetchAll(engine, ASKS);
        assert.equal(calls(), DRAFT_AHEAD_MAX_UNSHOWN, `drafted ${calls()} of ${ASKS.length} candidates`);
        assert.equal(engine.getActiveMode(), 'idle');
    });

    test('with no cap (the old behaviour) every candidate is drafted: the guard is the only change', async () => {
        const { engine, calls } = await makeEngine();
        engine.draftAheadGuard = new DraftAheadGuard(Infinity);
        await prefetchAll(engine, ASKS);
        assert.equal(calls(), ASKS.length);
    });

    test('an answer shown reopens drafting', async () => {
        const { engine, calls } = await makeEngine();
        await prefetchAll(engine, ASKS.slice(0, DRAFT_AHEAD_MAX_UNSHOWN + 1));
        assert.equal(calls(), DRAFT_AHEAD_MAX_UNSHOWN);
        engine.emit('suggested_answer', 'An answer the user saw.', 'q', 0.9, 1);
        engine.prefetchAutoAnswer('1-qx', ASKS.at(-1));
        await settle();
        assert.equal(calls(), DRAFT_AHEAD_MAX_UNSHOWN + 1);
    });

    test('an engine reset (new meeting) reopens drafting', async () => {
        const { engine, calls } = await makeEngine();
        await prefetchAll(engine, ASKS.slice(0, DRAFT_AHEAD_MAX_UNSHOWN + 1));
        engine.reset();
        engine.lastTriggerTime = 0;
        engine.prefetchAutoAnswer('2-q0', ASKS.at(-1));
        await settle();
        assert.equal(calls(), DRAFT_AHEAD_MAX_UNSHOWN + 1);
    });

    test('a draft that is not shown does not reopen it by itself', async () => {
        const { engine } = await makeEngine();
        let shown = 0;
        engine.on('suggested_answer', () => { shown += 1; });
        await prefetchAll(engine, ASKS.slice(0, 3));
        assert.equal(shown, 0, 'a speculative draft must not emit suggested_answer, or the guard would reset on every draft');
        assert.equal(engine.draftAheadGuard.unshownDrafts, 3);
    });

    test('the interim speculation is held too', async () => {
        const { engine, calls } = await makeEngine();
        engine.draftAheadGuard = new DraftAheadGuard(0);
        engine.maybeSpeculate({ speaker: 'interviewer', text: 'So how would you shard the orders table across regions', final: false, confidence: 0.95, timestamp: Date.now() });
        await settle(500);
        assert.equal(calls(), 0);
    });

    test('the interim speculation still drafts when the guard is open (unchanged)', async () => {
        const { engine, calls } = await makeEngine();
        engine.maybeSpeculate({ speaker: 'interviewer', text: 'So how would you shard the orders table across regions', final: false, confidence: 0.95, timestamp: Date.now() });
        await settle(500);
        assert.equal(calls(), 1);
        assert.equal(engine.draftAheadGuard.unshownDrafts, 1);
    });

    const INTERIM = { speaker: 'interviewer', text: 'So how would you shard the orders table across regions', final: false, confidence: 0.95, timestamp: Date.now() };

    test('with Auto Answer off (gate closed) nothing is drafted on interim speech: only Auto Answer adopts those drafts', async () => {
        const { engine, calls } = await makeEngine();
        engine.setInterimDraftGate(() => false);
        engine.maybeSpeculate({ ...INTERIM, timestamp: Date.now() });
        await settle(500);
        assert.equal(calls(), 0);
        assert.equal(engine.draftAheadGuard.unshownDrafts, 0, 'a gated draft is not counted');
    });

    test('with Auto Answer on (gate open) the interim draft runs; a gate that throws reads as closed', async () => {
        const open = await makeEngine();
        open.engine.setInterimDraftGate(() => true);
        open.engine.maybeSpeculate({ ...INTERIM, timestamp: Date.now() });
        await settle(500);
        assert.equal(open.calls(), 1);
        const broken = await makeEngine();
        broken.engine.setInterimDraftGate(() => { throw new Error('settings unavailable'); });
        broken.engine.maybeSpeculate({ ...INTERIM, timestamp: Date.now() });
        await settle(500);
        assert.equal(broken.calls(), 0);
    });

    test('the Auto Answer prefetch is not gated by it (it only runs while Auto Answer judges)', async () => {
        const { engine, calls } = await makeEngine();
        engine.setInterimDraftGate(() => false);
        engine.prefetchAutoAnswer('1-q0', ASKS[0]);
        await settle();
        assert.equal(calls(), 1);
    });
});

describe('wiring', () => {
    test('main gates interim drafts on drafting ahead and isAutoAnswerActive, through the manager', () => {
        const root = path.resolve(__dirname, '../../..');
        const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
        // Decide first, then generate (2026-12-12): closed unless drafting ahead is switched back on.
        assert.match(main, /this\.intelligenceManager\.setInterimDraftGate\(\(\) => autoAnswerDraftsAhead\(process\.env\) && this\.isAutoAnswerActive\(\)\)/);
        const mgr = fs.readFileSync(path.join(root, 'electron/IntelligenceManager.ts'), 'utf8');
        assert.match(mgr, /setInterimDraftGate\(gate: \(\(\) => boolean\) \| null\): void \{\s*this\.engine\.setInterimDraftGate\(gate\);/);
    });
});

