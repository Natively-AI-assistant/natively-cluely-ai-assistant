/**
 * Auto Answer decides first, then generates (2026-12-12).
 *
 * It used to start writing an answer while the decider was still ruling (the
 * host's prefetchAnswer hook) and on interim interviewer speech. Replayed on 8
 * recorded interviews and calls, waiting for the decision showed as many
 * answers, none written before the question was finished (6 before), no paid
 * draft that nobody saw (114 before) and about half the AI tokens per shown
 * answer, at about 0.2 s (on-device decider) to 0.8 s (cloud judge) later.
 * NATIVELY_AUTO_ANSWER_DRAFT_AHEAD=on restores the old behaviour.
 *
 * Pinned here: the switch, main's wiring of both triggers to it, and, on the
 * real engine with main's decide-first host, that no answer starts before the
 * verdict and none starts on a "no". No platform branch: the same on macOS and
 * Windows.
 */
import { test, describe } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../../..');
const { autoAnswerDraftsAhead } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/llm/draftAheadGuard.js')).href);
const { SimpleAutoAnswerEngine } = require(path.join(root, 'dist-electron/premium/electron/autoAnswer/SimpleAutoAnswer.js'));
const { FakeClock } = await import(pathToFileURL(path.join(root, 'premium/electron/autoAnswer/__tests__/fakeClock.mjs')).href);

const verdict = (action) => JSON.stringify({
    is_ask: action === 'answer', directed_at_user: action === 'answer', complete: true,
    act: action === 'answer' ? 'question' : 'statement', action,
    answerability: action === 'answer' ? 0.95 : 0.05, question_text: null,
});

/** The host block main.ts hands the engine, brace-matched. */
function hostBlock(source) {
    const start = source.indexOf('loadAutoAnswerPremium().createEngine({');
    assert.notEqual(start, -1, 'the Auto Answer host block must exist in main.ts');
    let depth = 0;
    for (let i = source.indexOf('{', start); i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    throw new Error('unbalanced braces in the host block');
}

describe('the switch', () => {
    test('decides first unless NATIVELY_AUTO_ANSWER_DRAFT_AHEAD=on', () => {
        assert.equal(autoAnswerDraftsAhead({}), false);
        assert.equal(autoAnswerDraftsAhead({ NATIVELY_AUTO_ANSWER_DRAFT_AHEAD: '' }), false);
        assert.equal(autoAnswerDraftsAhead({ NATIVELY_AUTO_ANSWER_DRAFT_AHEAD: 'off' }), false);
        assert.equal(autoAnswerDraftsAhead({ NATIVELY_AUTO_ANSWER_DRAFT_AHEAD: '1' }), false);
        assert.equal(autoAnswerDraftsAhead({ NATIVELY_AUTO_ANSWER_DRAFT_AHEAD: 'on' }), true);
        assert.equal(autoAnswerDraftsAhead({ NATIVELY_AUTO_ANSWER_DRAFT_AHEAD: ' ON ' }), true);
    });
});

describe('main wiring', () => {
    const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');

    test('the prefetch hook exists only when drafting ahead is on', () => {
        const block = hostBlock(main);
        const hooks = [...block.matchAll(/prefetchAnswer\s*:/g)];
        assert.equal(hooks.length, 1, 'one prefetchAnswer hook in the host block');
        const guard = block.indexOf('...(autoAnswerDraftsAhead(process.env) ? {');
        assert.notEqual(guard, -1, 'the hook sits behind autoAnswerDraftsAhead');
        const hookAt = hooks[0].index;
        const close = block.indexOf('} : {}),', guard);
        assert.ok(guard < hookAt && hookAt < close, 'prefetchAnswer is inside the guarded spread');
    });

    test('interim drafts wait for drafting ahead too', () => {
        assert.match(main, /setInterimDraftGate\(\(\) => autoAnswerDraftsAhead\(process\.env\) && this\.isAutoAnswerActive\(\)\)/);
        assert.match(main, /import \{ autoAnswerDraftsAhead, autoAnswerStartsAtVerdict \} from '\.\/llm\/draftAheadGuard'/);
    });
});

describe('the engine with the decide-first host', () => {
    async function run(action) {
        const clock = new FakeClock();
        const order = [];
        const host = {
            isEnabled: () => true, isMeetingActive: () => true, meetingGeneration: () => 1, engineAccepting: () => true,
            recentTurns: () => [], log: () => {},
            // No prefetchAnswer: what main hands the engine by default.
            judgeCandidate: () => {
                order.push('judge_start');
                return new Promise((resolve) => clock.setTimeout(() => { order.push('verdict'); resolve(verdict(action)); }, 850));
            },
            dispatch: () => { order.push('answer_started'); },
        };
        const engine = new SimpleAutoAnswerEngine(host, clock);
        engine.onMeetingStart();
        engine.ingest({ speaker: 'interviewer', text: 'How would you shard the orders table across regions?', final: true, timestamp: clock.now(), origin: 'stt', punctuationSource: 'provider' });
        for (let t = 0; t < 6000; t += 20) { clock.advance(20); await new Promise((r) => setImmediate(r)); }
        return order;
    }

    test('the answer starts only after the verdict says answer', async () => {
        const order = await run('answer');
        assert.deepEqual(order, ['judge_start', 'verdict', 'answer_started']);
    });

    test('a "no" starts nothing', async () => {
        const order = await run('silent');
        assert.deepEqual(order, ['judge_start', 'verdict']);
    });
});

describe('start at the held verdict (2026-12-13)', () => {
  test('on unless NATIVELY_AUTO_ANSWER_START_AT_VERDICT=off', async () => {
    const { autoAnswerStartsAtVerdict } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/llm/draftAheadGuard.js')).href);
    assert.equal(autoAnswerStartsAtVerdict({}), true);
    assert.equal(autoAnswerStartsAtVerdict({ NATIVELY_AUTO_ANSWER_START_AT_VERDICT: 'OFF ' }), false);
    assert.equal(autoAnswerStartsAtVerdict({ NATIVELY_AUTO_ANSWER_START_AT_VERDICT: 'on' }), true);
  });
  test('main.ts hands the engine startHeldAnswer behind that switch, and prefetchAnswer stays behind draft-ahead', () => {
    const src = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
    assert.match(src, /\.\.\.\(autoAnswerStartsAtVerdict\(process\.env\) \? \{\s*startHeldAnswer: \(id: string, text: string\) => this\.intelligenceManager\.prefetchAutoAnswer\(id, text\),/);
    assert.match(src, /\.\.\.\(autoAnswerDraftsAhead\(process\.env\) \? \{\s*prefetchAnswer:/);
  });
});
