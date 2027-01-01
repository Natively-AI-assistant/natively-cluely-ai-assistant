/**
 * Issue #774 (2026-11-21): a manual What to Answer press made while the
 * interviewer is still talking answered the words heard at the press.
 *
 * Windows 11, Natively 3.2.1, Deepgram. Three presses in one interview:
 *  - 15:00.5 heard "Or your application port"; both channels finalised
 *    "application portfolio" by 15:01.1; the 15:07 answer was about network ports.
 *  - 28:54.0 heard "...There could be zero"; the interviewer finished "zero one
 *    two" at 28:56.6; the 29:00 answer treated zero as a count.
 *  - 33:25.9 heard "how do you intact"; "with other AWS services?" landed at
 *    33:26.2; the 33:41 answer explained how SQS invokes Lambda.
 *
 * The fix: when an interviewer final finishes the question a press heard while
 * its answer is still being written, the answer starts again, once, from the
 * finished transcript (electron/llm/pressQuestionCompletion.ts). Stubs only:
 * no model, no network, no platform branch.
 *
 * Run under Electron, as `npm test` does:
 *   npm run build:electron && ELECTRON_RUN_AS_NODE=1 npx electron --test --test-force-exit electron/services/__tests__/PressAnswersFinishedQuestion2026_11_21.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const { liveAnswerDiscardKeepsThinking } = await import(pathToFileURL(path.resolve(__dirname, '../../../src/lib/chatStreamGuard.mjs')).href);
const {
    finalCompletesPressedQuestion,
    LIVE_INTERIM_AT_PRESS_MS,
    FINAL_AFTER_LIVE_INTERIM_MS,
    FINAL_AFTER_QUIET_PRESS_MS,
} = require(path.join(dist, 'llm/pressQuestionCompletion.js'));

describe('does a final finish the question the press heard?', () => {
    const T = 1_000_000;

    test('application portfolio: the final replaces the cut-off word, 0.6 s after the press', () => {
        const snap = { readAt: T, interimAt: T - 300, heardInterim: 'Or your application port' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'Your application portfolio?', timestamp: T + 600 }), true);
    });

    test('RGB labels: the final adds "one two", 2.6 s after the press', () => {
        const heard = 'Again, the... Yeah. The idea should any three distinct types. You know? There could be zero';
        const snap = { readAt: T, interimAt: T - 400, heardInterim: heard };
        const fin = 'Again, the... Yeah. The idea should any three distinct types. You know? There could be zero one two or, you know, something like that. You know? So';
        assert.equal(finalCompletesPressedQuestion(snap, { text: fin, timestamp: T + 2_600 }), true);
    });

    test('Lambda: the rest of the sentence lands as its own final, 0.3 s after the press', () => {
        const snap = { readAt: T, interimAt: null, heardInterim: '' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'with other AWS services?', timestamp: T + 300 }), true);
    });

    test('a final that only confirms the interim the press read changes nothing', () => {
        const snap = { readAt: T, interimAt: T - 200, heardInterim: 'How would you scale the write path?' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'How would you scale the write path?', timestamp: T + 400 }), false);
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'scale the write path', timestamp: T + 400 }), false, 'a shorter final inside the heard words');
    });

    test('mid-sentence at the press: a final up to 5 s later still finishes it', () => {
        const snap = { readAt: T, interimAt: T - LIVE_INTERIM_AT_PRESS_MS, heardInterim: 'so tell me about' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'so tell me about your last project', timestamp: T + FINAL_AFTER_LIVE_INTERIM_MS }), true);
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'so tell me about your last project', timestamp: T + FINAL_AFTER_LIVE_INTERIM_MS + 1 }), false);
    });

    test('quiet at the press: only a final that soon was already under way', () => {
        const snap = { readAt: T, interimAt: null, heardInterim: '' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'Take your time.', timestamp: T + FINAL_AFTER_QUIET_PRESS_MS }), true);
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'Take your time.', timestamp: T + FINAL_AFTER_QUIET_PRESS_MS + 1 }), false);
        const stale = { readAt: T, interimAt: T - LIVE_INTERIM_AT_PRESS_MS - 1, heardInterim: '' };
        assert.equal(finalCompletesPressedQuestion(stale, { text: 'Take your time.', timestamp: T + 3_000 }), false, 'an old interim is not speech at the press');
    });

    test('a final from before the press, an empty final or a broken clock never restarts', () => {
        const snap = { readAt: T, interimAt: T - 100, heardInterim: 'what about' };
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'what about caching?', timestamp: T - 1 }), false);
        assert.equal(finalCompletesPressedQuestion(snap, { text: ' ... ', timestamp: T + 100 }), false);
        assert.equal(finalCompletesPressedQuestion(snap, { text: 'what about caching?', timestamp: Number.NaN }), false);
    });
});

// ── The engine: a real IntelligenceEngine with a scripted model ─────────────

const SAID = 'Again, the... Yeah. The idea should any three distinct types.';
const INTERIM = 'You know? There could be zero';
const FINAL = 'You know? There could be zero one two or, you know, something like that. You know? So';
const CUT_OFF_ANSWER = 'Zero occurrences of a type are fine, and an empty list works too.';
const FINISHED_ANSWER = 'Yes. 0, 1 and 2 can stand in for red, green and blue in the same three-pointer partition.';

async function until(cond, ms = 4000) {
    const t0 = Date.now();
    while (!cond()) { if (Date.now() - t0 > ms) throw new Error('condition not met in time'); await new Promise((r) => setTimeout(r, 5)); }
}
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }

/** Run 1 streams a head, then waits for `releaseFirst()`. Later runs answer at once. */
async function makeEngine() {
    const { IntelligenceEngine } = await import(pathToFileURL(path.join(dist, 'IntelligenceEngine.js')).href);
    const { SessionTracker } = require(path.join(dist, 'SessionTracker.js'));
    const session = new SessionTracker();
    const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, session);
    engine.lastTriggerTime = 0;
    engine.verifyAnswerClaims = async (o) => o.answer;
    const first = deferred();
    const transcripts = [];
    engine.whatToAnswerLLM = {
        async *generateStream(prepared) {
            transcripts.push(String(prepared));
            if (transcripts.length === 1) { yield 'Zero occurrences of a type are fine, '; await first.promise; yield 'and an empty list works too.'; return; }
            yield FINISHED_ANSWER;
        },
    };
    const tokens = [];
    const finals = [];
    const discards = [];
    engine.on('suggested_answer_token', (text, _q, _c, gen) => tokens.push({ text, gen }));
    engine.on('suggested_answer', (text, question, _c, gen) => finals.push({ text, question, gen }));
    engine.on('suggested_answer_discard', (reason, gen) => discards.push({ reason, gen }));
    session.addTranscript({ speaker: 'interviewer', text: SAID, timestamp: Date.now() - 3_000, final: true });
    engine.handleTranscript({ speaker: 'interviewer', text: INTERIM, timestamp: Date.now(), final: false, confidence: 0.9 });
    return { engine, session, transcripts, tokens, finals, discards, releaseFirst: () => first.resolve() };
}

/** Run 1 paints a head past the 40-char first-paint hold (so it has an open row), then waits. */
function paintFirstRun(h) {
    const hold = deferred();
    let runs = 0;
    h.engine.whatToAnswerLLM = {
        async *generateStream(prepared) {
            runs += 1;
            h.transcripts.push(String(prepared));
            if (runs === 1) { yield 'Zero occurrences of a type are fine, and so is '; await hold.promise; yield 'an empty list.'; return; }
            yield FINISHED_ANSWER;
        },
    };
    return () => hold.resolve();
}

const press = (engine, question) => engine.runWhatShouldISay(question, 0.8, undefined, { skipCooldown: true, forceFresh: true });
const interviewerFinal = (h, text, offsetMs = 0) =>
    h.engine.handleTranscript({ speaker: 'interviewer', text, timestamp: Date.now() + offsetMs, final: true, confidence: 0.9 });

describe('the engine answers the finished question', () => {
    test('#774: the finished line arrives mid-answer → the answer starts again from it, and the press returns that answer', async () => {
        const h = await makeEngine();
        const recorded = [];
        h.engine.recordLiveTurn = (answer, _screen, heard) => recorded.push({ answer, heard });
        const pressed = press(h.engine);
        await until(() => h.transcripts.length === 1);
        assert.match(h.transcripts[0], /there could be zero/i);
        assert.doesNotMatch(h.transcripts[0], /zero one two/i, 'the press heard only the interim');

        interviewerFinal(h, FINAL);
        await until(() => h.transcripts.length === 2);
        assert.match(h.transcripts[1], /zero one two/i, 'the new run reads the finished line');
        h.releaseFirst();

        const answer = await pressed;
        assert.equal(answer, FINISHED_ANSWER);
        assert.equal(h.finals.length, 1, 'one answer reaches the overlay');
        assert.equal(h.finals[0].text, FINISHED_ANSWER);
        assert.ok(!h.finals.some((f) => f.text.includes(CUT_OFF_ANSWER)));
        const firstGen = h.tokens[0]?.gen;
        if (firstGen !== undefined && firstGen !== h.finals[0].gen) {
            assert.ok(h.discards.some((d) => d.gen === firstGen), 'the cut-off answer\'s open row is discarded');
        }
        assert.equal(h.engine.getActiveMode(), 'idle');
        assert.equal(recorded.length, 1, 'the press is recorded once');
        assert.equal(recorded[0].answer, FINISHED_ANSWER);
        assert.match(recorded[0].heard, /zero one two/i, 'filed under the finished question');
    });

    test('the replaced answer had words on screen → its row is discarded as "restarted", not "superseded"', async () => {
        const h = await makeEngine();
        const releaseFirst = paintFirstRun(h);
        const pressed = press(h.engine);
        await until(() => h.tokens.length >= 1);
        const firstGen = h.tokens[0].gen;
        interviewerFinal(h, FINAL);
        await until(() => h.transcripts.length === 2);
        releaseFirst(); // the stub ignores its abort; a real stream unwinds at once
        assert.equal(await pressed, FINISHED_ANSWER);
        await until(() => h.discards.some((d) => d.gen === firstGen));
        assert.deepEqual(h.discards.filter((d) => d.gen === firstGen).map((d) => d.reason), ['restarted'],
            'the overlay keeps Thinking for a restart (liveAnswerDiscardKeepsThinking)');
        assert.equal(liveAnswerDiscardKeepsThinking('restarted'), true);
    });

    test('a second press still discards the first answer as "superseded" (Thinking comes from the new press)', async () => {
        const h = await makeEngine();
        const releaseFirst = paintFirstRun(h);
        const first = press(h.engine);
        await until(() => h.tokens.length >= 1);
        const firstGen = h.tokens[0].gen;
        const second = press(h.engine);
        await until(() => h.transcripts.length === 2);
        releaseFirst();
        await Promise.allSettled([first, second]);
        await until(() => h.discards.some((d) => d.gen === firstGen));
        assert.deepEqual(h.discards.filter((d) => d.gen === firstGen).map((d) => d.reason), ['superseded']);
        assert.equal(liveAnswerDiscardKeepsThinking('superseded'), false);
    });

    test('restarts once: a second final while the new answer runs does not start a third', async () => {
        const h = await makeEngine();
        let release2;
        const second = new Promise((r) => { release2 = r; });
        const hold1 = deferred();
        const runs = [];
        h.engine.whatToAnswerLLM = {
            async *generateStream(prepared) {
                runs.push(String(prepared));
                // Run 1 hangs (ignores its abort) until the press has returned:
                // the press must not wait for the replaced run to unwind.
                if (runs.length === 1) { await hold1.promise; return; }
                yield 'Part one of the answer, '; await second; yield 'part two.';
            },
        };
        const pressed = press(h.engine);
        await until(() => runs.length === 1);
        interviewerFinal(h, FINAL);
        await until(() => runs.length === 2);
        interviewerFinal(h, 'And can you do it in one pass?', 200);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(runs.length, 2);
        release2();
        assert.equal(await pressed, 'Part one of the answer, part two.');
        hold1.resolve();
    });

    test('the finished line lands after the answer was shown → that answer stays, and the finished question gets its own answer under it', async () => {
        const h = await makeEngine();
        const recorded = [];
        h.engine.recordLiveTurn = (answer, _screen, heard) => recorded.push({ answer, heard });
        h.releaseFirst();
        const answer = await press(h.engine);
        assert.match(answer, /empty list works too/, 'the press returns its own answer');
        interviewerFinal(h, FINAL);
        await until(() => h.finals.length === 2);
        assert.equal(h.transcripts.length, 2);
        assert.match(h.transcripts[1], /zero one two/i, 'the new answer reads the finished line');
        assert.match(h.finals[0].text, /empty list works too/, 'the shown answer is kept');
        assert.equal(h.finals[1].text, FINISHED_ANSWER);
        assert.ok(h.finals[1].gen > h.finals[0].gen, 'a new row, under the first');
        assert.ok(!h.discards.some((d) => d.gen === h.finals[0].gen), 'the shown answer is never discarded');
        await until(() => recorded.length === 2);
        assert.match(recorded[1].heard, /zero one two/i, 'the new answer is its own turn, under the finished question');
        await until(() => h.engine.getActiveMode() === 'idle');

        // Once per press: another line does not start a third answer.
        interviewerFinal(h, 'And can you do it in one pass?', 300);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 2);
    });

    test('the finished line lands the moment the answer shows, before the press returns → answered under it after the press is recorded', async () => {
        const h = await makeEngine();
        const order = [];
        h.engine.recordLiveTurn = (answer, _screen, heard) => order.push({ answer, heard });
        const pressed = press(h.engine);
        await until(() => h.transcripts.length === 1);
        // Registered after the press's own listener, so the answer counts as shown.
        h.engine.once('suggested_answer', () => interviewerFinal(h, FINAL));
        h.releaseFirst();
        assert.match(await pressed, /empty list works too/);
        await until(() => h.finals.length === 2);
        assert.equal(h.finals[1].text, FINISHED_ANSWER);
        await until(() => order.length === 2);
        assert.match(order[0].answer, /empty list works too/, 'the press is recorded first');
        assert.equal(order[1].answer, FINISHED_ANSWER);
    });

    test('after the answer was shown: a line that repeats what the press heard, or a later sentence, adds nothing', async () => {
        const h = await makeEngine();
        h.releaseFirst();
        await press(h.engine);
        interviewerFinal(h, INTERIM);
        interviewerFinal(h, 'Okay, take your time, no rush.', FINAL_AFTER_LIVE_INTERIM_MS + 500);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 1);
        assert.equal(h.finals.length, 1);
    });

    test('after the answer was shown: a second press in between wins, the first press adds nothing', async () => {
        const h = await makeEngine();
        h.releaseFirst();
        await press(h.engine);
        await press(h.engine);
        assert.equal(h.transcripts.length, 2);
        interviewerFinal(h, FINAL);
        await until(() => h.transcripts.length === 3);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 3, 'only the latest press answers the finished line, once');
    });

    test('a final that repeats what the press already heard does not restart', async () => {
        const h = await makeEngine();
        const pressed = press(h.engine);
        await until(() => h.transcripts.length === 1);
        interviewerFinal(h, INTERIM);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 1);
        h.releaseFirst();
        assert.match(await pressed, /empty list works too/);
    });

    test('a typed question is never restarted by the transcript', async () => {
        const h = await makeEngine();
        const pressed = press(h.engine, 'Does the three-pointer partition work for numeric labels?');
        await until(() => h.transcripts.length === 1);
        interviewerFinal(h, FINAL);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 1);
        h.releaseFirst();
        await pressed;
    });

    test('a new sentence long after the press is not the press\'s question', async () => {
        const h = await makeEngine();
        const pressed = press(h.engine);
        await until(() => h.transcripts.length === 1);
        interviewerFinal(h, 'Okay, take your time, no rush.', FINAL_AFTER_LIVE_INTERIM_MS + 500);
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(h.transcripts.length, 1);
        h.releaseFirst();
        await pressed;
    });
});

// ── The user asks into their own microphone (2026-12-24, macOS) ─────────────
//
// The key was pressed 0.17 s before the recognizer sent the user's question.
// The press found the question before it and answered that one a second time.

describe('a question the user says themselves', () => {
    const ASKED = 'How does a letter leave the queue?';
    const LATE = 'And what happens when every line is busy?';

    /** `asker` asked and was answered; `since` was said after that. Then the key is pressed. */
    async function pressed(asker, since = [], askedMsAgo = 20_000) {
        const h = await makeEngine();
        const recorded = [];
        h.engine.recordLiveTurn = (answer, _screen, heard) => recorded.push({ answer, heard });
        h.session.reset();
        h.session.addTranscript({ speaker: asker, text: ASKED, timestamp: Date.now() - askedMsAgo, final: true });
        h.session.addAssistantMessage('It goes out with the next batch, a minute later at most.');
        await new Promise((r) => setTimeout(r, 5));
        for (const [speaker, text] of since) h.session.addTranscript({ speaker, text, timestamp: Date.now(), final: true });
        const answer = press(h.engine);
        await until(() => h.transcripts.length === 1);
        const userFinal = async (text, msAfterPress) => {
            h.engine.handleTranscript({ speaker: 'user', text, timestamp: Date.now() + msAfterPress, final: true, confidence: 0.9 });
            await new Promise((r) => setTimeout(r, 50));
        };
        const finish = () => { h.releaseFirst(); return answer; };
        return { ...h, recorded, userFinal, finish };
    }

    test('it lands just after the press: it is answered, and the question before it is not answered again', async () => {
        const goesOn = [['user', 'How often is a letter tried again?']];
        // The user read the answer out, or the interviewer said thanks: the question still has its answer.
        const readOut = [['user', 'It goes out with the next batch.']];
        const thanks = [['interviewer', 'Great, thanks.']];
        for (const [asker, since] of [['user', []], ['interviewer', []], ['user', goesOn], ['interviewer', readOut], ['interviewer', thanks]]) {
            const h = await pressed(asker, since);
            await h.userFinal(LATE, 170);
            assert.equal(h.transcripts.length, 2, `${asker} asked before, ${since.length} lines since`);
            assert.equal(await h.finish(), FINISHED_ANSWER);
            assert.deepEqual(h.finals.map((f) => f.text), [FINISHED_ANSWER]);
            assert.deepEqual(h.recorded, [{ answer: FINISHED_ANSWER, heard: LATE }]);
        }
    });

    test('thanks, a remark, or a question long after the press leaves the answer alone', async () => {
        for (const [text, after] of [['Thanks.', 300], ['Okay, let me think about it.', 300], [LATE, FINAL_AFTER_QUIET_PRESS_MS + 500]]) {
            const h = await pressed('user');
            await h.userFinal(text, after);
            assert.equal(h.transcripts.length, 1, text);
            assert.match(await h.finish(), /empty list works too/);
        }
    });

    test('a line that the press would not take as its question never makes it answer the old one again', async () => {
        for (const asker of ['user', 'interviewer']) {
            for (const text of [LATE, ASKED, 'Why does it stop after that?', 'What do you mean by that?', 'Und was passiert, wenn alle Leitungen belegt sind?', 'So how does a letter leave the queue, well...']) {
                const h = await pressed(asker);
                await h.userFinal(text, 170);
                await h.finish();
                const { heard } = h.recorded[0];
                assert.ok(h.transcripts.length === 1 || heard === text, `${asker} asked before, then "${text}": started again and answered "${heard}"`);
            }
        }
    });

    test('an answer that has begun leaves the answer on its way alone', async () => {
        for (const text of ['Sure, so when I was at Acme we rebuilt the whole queue.', 'It is a batch job and it is reliable, which means the client retries.']) {
            const h = await pressed('interviewer');
            await h.userFinal(text, 300);
            assert.equal(h.transcripts.length, 1, text);
            assert.match(await h.finish(), /empty list works too/);
        }
    });

    test('a line said over the other party is not the user asking (#775)', async () => {
        const h = await pressed('interviewer', [], 500);
        await h.userFinal('And what happens to it when every line is busy today?', 20);
        assert.equal(h.transcripts.length, 1);
        assert.match(await h.finish(), /empty list works too/);
    });

    test('over a new question of the other party the user is replying, not asking', async () => {
        const h = await pressed('interviewer', [['interviewer', 'Why did you choose Postgres for this?']]);
        await h.userFinal('So, what did we choose it for?', 300);
        assert.equal(h.transcripts.length, 1);
        assert.match(await h.finish(), /empty list works too/);
    });
});
