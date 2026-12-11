/**
 * A draft written ahead pays for its claim check only if it is adopted
 * (quota-burn investigation 2026-12-11/12). On 3.3.1 the verifier's second
 * call (the answer's prompt replayed plus ~1,750 tokens of instructions) ran
 * at the end of every speculative draft, shown or not: in one Windows meeting
 * 6 of its 7 checks were on drafts nobody saw. Now an unadopted draft keeps
 * what the check needs and runs it at adoption, before the reveal. A draft
 * adopted mid-stream is checked at its end exactly as before.
 *
 * Fake-LLM engine harness (SmallTalkNotDrafted2026_11_13); verifyAnswerClaims
 * is replaced by a counter that can edit the text. No platform branch.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const { IntelligenceEngine } = await import(pathToFileURL(path.join(dist, 'IntelligenceEngine.js')).href);
const { SessionTracker } = require(path.join(dist, 'SessionTracker.js'));

const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const ASK = 'Have you worked with Kafka in production before?';
const DRAFT = 'I have run Kafka pipelines in production for two years, mostly for order events.';
const EDITED = 'I have run Kafka pipelines for order events.';

function makeEngine({ slowStream = false, onVerify } = {}) {
    const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, new SessionTracker());
    engine.lastTriggerTime = 0;
    const counts = { streams: 0, verify: 0 };
    engine.whatToAnswerLLM = {
        async *generateStream() {
            counts.streams += 1;
            if (!slowStream) { yield DRAFT; return; }
            for (const w of DRAFT.split(' ')) { yield `${w} `; await settle(25); }
        },
    };
    engine.verifyAnswerClaims = async (opts) => {
        counts.verify += 1;
        if (onVerify) return onVerify(opts, engine);
        return EDITED;
    };
    const shown = [];
    engine.on('suggested_answer', (text) => shown.push(text));
    const discarded = [];
    engine.on('suggested_answer_discard', (reason) => discarded.push(reason));
    return { engine, counts, shown, discarded };
}

const adopt = (engine, id = '1-q0') => engine.runAutoAnswer(
    { id, text: ASK, confidence: 0.9, answerability: 0.9, dialogueAct: 'general_question', isFollowUp: false, candidateGeneration: 1 },
    { reuseSpeculative: true, context: `[INTERVIEWER] ${ASK}` },
);

test('a draft nobody adopted makes no claim-check call; the check is kept on the draft', async () => {
    const { engine, counts, shown } = makeEngine();
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    assert.equal(counts.streams, 1);
    assert.equal(counts.verify, 0);
    assert.ok(engine.speculativeAnswer?.deferredClaimCheck, 'the finished draft carries its deferred check');
    assert.equal(engine.speculativeAnswer.deferredClaimCheck.question, ASK);
    assert.equal(typeof engine.speculativeAnswer.deferredClaimCheck.turnKey, 'object');
    assert.deepEqual(shown, []);
});

test('adopting the finished draft runs the check once, then shows the checked text', async () => {
    const { engine, counts, shown } = makeEngine();
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    await adopt(engine);
    await settle();
    assert.equal(counts.verify, 1);
    assert.equal(counts.streams, 1, 'adopted, not answered afresh');
    assert.equal(shown.length, 1);
    assert.equal(shown[0], EDITED);
});

test('the check runs on the draft text, with its own live signal and the run\'s signal only as the replay key', async () => {
    let seen;
    const { engine } = makeEngine({ onVerify: (opts) => { seen = opts; return opts.answer; } });
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    const key = engine.speculativeAnswer.deferredClaimCheck.turnKey;
    await adopt(engine);
    await settle();
    assert.equal(seen.answer.trim(), DRAFT);
    assert.equal(seen.turnKey, key);
    assert.notEqual(seen.signal, key);
    assert.equal(seen.signal.aborted, false);
});

test('a newer run during the check drops the draft instead of showing it late', async () => {
    const { engine, shown } = makeEngine({ onVerify: async (opts, e) => { e.currentGenerationId += 1; return opts.answer; } });
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    await adopt(engine);
    await settle();
    assert.deepEqual(shown, []);
});

test('an engine reset during the check drops it too', async () => {
    const { engine, shown } = makeEngine({ onVerify: async (opts, e) => { e.reset(); return opts.answer; } });
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    await adopt(engine);
    await settle();
    assert.deepEqual(shown, []);
});

test('a check that throws still shows the draft as written', async () => {
    const { engine, shown } = makeEngine({ onVerify: async () => { throw new Error('provider down'); } });
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle();
    await adopt(engine);
    await settle();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].trim(), DRAFT);
});

test('a draft adopted while still streaming is checked at its end as before (one call, nothing deferred)', async () => {
    const { engine, counts, shown } = makeEngine({ slowStream: true });
    engine.prefetchAutoAnswer('1-q0', ASK);
    await settle(60);
    assert.equal(counts.verify, 0, 'still streaming');
    await adopt(engine);
    await settle(DRAFT.split(' ').length * 25 + 300);
    assert.equal(counts.verify, 1);
    assert.equal(shown.at(-1), EDITED);
});

test('a manual press is checked inline as before', async () => {
    const { engine, counts } = makeEngine();
    await engine.runWhatShouldISay(ASK, 0.9, undefined, { skipCooldown: true, forceFresh: true });
    assert.equal(counts.verify, 1);
});
