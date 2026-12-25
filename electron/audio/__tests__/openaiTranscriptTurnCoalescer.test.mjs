import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const compiledPath = path.resolve(
    __dirname,
    '../../../dist-electron/electron/audio/openaiTranscriptTurnCoalescer.js',
);

if (!fs.existsSync(compiledPath)) {
    throw new Error(
        `Compiled file not found: ${compiledPath}\n` +
        `Run 'npm run build:electron' before this test suite.`
    );
}

const { OpenAITranscriptTurnCoalescer } = await import(pathToFileURL(compiledPath).href);

describe('OpenAITranscriptTurnCoalescer', () => {
    test('does not emit final on word-level completed events until speech_stopped', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        c.onCompleted('and');
        c.onCompleted('space');
        c.onCompleted('from');
        c.onCompleted('the');
        assert.strictEqual(c.getPartialText(), 'and space from the');

        const finalText = c.onSpeechStopped();
        assert.strictEqual(finalText, 'and space from the');
    });

    test('accumulates deltas into one partial preview string', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        assert.strictEqual(c.onDelta('Hello'), 'Hello');
        assert.strictEqual(c.onDelta(', how'), 'Hello, how');
        assert.strictEqual(c.getPartialText(), 'Hello, how');
    });

    test('speech_started flushes orphan turn from prior utterance', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        c.onCompleted('first sentence');
        const orphan = c.onSpeechStarted();
        assert.strictEqual(orphan, 'first sentence');
        assert.strictEqual(c.getPartialText(), null);
    });

    test('flush emits pending text without speech_stopped (stop()/finalize path)', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        c.onDelta('trailing words');
        assert.strictEqual(c.flush(), 'trailing words');
        assert.strictEqual(c.getPartialText(), null);
    });

    // Measured live 2026-09-23 (gpt-4o-transcribe, server_vad): speech_stopped
    // arrives FIRST — it is what commits the audio — and the transcription
    // follows it. Before this, the stop returned nothing and the turn's final
    // only surfaced as the orphan of the NEXT speech_started: a turn late.
    test('LIVE ORDER: completed after speech_stopped finalizes the stopped turn', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        assert.strictEqual(c.onSpeechStopped(), null, 'no text yet at the stop');
        c.onDelta('Why did you');
        assert.strictEqual(c.takeAwaitedFinal(), null, 'deltas alone do not finalize');
        c.onCompleted('Why did you choose Postgres?');
        assert.strictEqual(c.takeAwaitedFinal(), 'Why did you choose Postgres?');
        assert.strictEqual(c.getPartialText(), null);
        assert.strictEqual(c.takeAwaitedFinal(), null, 'one final per stopped turn');
    });

    test('completed arriving BEFORE the stop keeps the original behaviour (no early final)', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        c.onCompleted('and');
        assert.strictEqual(c.takeAwaitedFinal(), null, 'turn has not stopped');
        assert.strictEqual(c.onSpeechStopped(), 'and');
        c.onCompleted('late');
        assert.strictEqual(c.takeAwaitedFinal(), null, 'stop already produced this turn\'s final');
    });

    // 2026-12-26: the start of the next turn forgot the one still waiting for its text (the
    // service sends that 0.3-0.5 s after the stop): the final came a turn late, and the next
    // turn's too.
    for (const [name, a, b] of [['with item ids', 'a', 'b'], ['without', undefined, undefined]]) {
        test(`the speaker goes on before the text has come, ${name}: each turn gets its own, at once`, () => {
            const c = new OpenAITranscriptTurnCoalescer();
            c.onSpeechStarted(a);
            assert.strictEqual(c.onSpeechStopped(a), null);
            assert.strictEqual(c.onDelta('Tell me', a), 'Tell me');
            assert.strictEqual(c.onSpeechStarted(b), null, 'not half a sentence as a final');
            assert.strictEqual(c.onDelta(' about a project', a), 'Tell me about a project');
            c.onCompleted('Tell me about a project', a);
            assert.strictEqual(c.takeAwaitedFinal(), 'Tell me about a project');
            assert.strictEqual(c.onSpeechStopped(b), null);
            c.onCompleted('that changed late.', b);
            assert.strictEqual(c.takeAwaitedFinal(), 'that changed late.');
            assert.strictEqual(c.takeAwaitedFinal(), null);
            assert.strictEqual(c.flush(), null);
        });
    }

    test('the text of the later turn comes first: neither gets the other\'s', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        for (const id of ['a', 'b']) { c.onSpeechStarted(id); c.onSpeechStopped(id); }
        c.onDelta('One', 'a');
        c.onCompleted('Two.', 'b');
        assert.strictEqual(c.takeAwaitedFinal(), 'Two.');
        c.onCompleted('One.', 'a');
        assert.strictEqual(c.takeAwaitedFinal(), 'One.');
    });

    test('a turn without words, and one the service failed on: the next is not held up', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted('a'); c.onSpeechStopped('a');
        assert.strictEqual(c.onCompleted('', 'a'), null);
        assert.strictEqual(c.takeAwaitedFinal(), null);
        c.onSpeechStarted('b'); c.onSpeechStopped('b');
        c.onDelta('half a', 'b');
        assert.strictEqual(c.onFailed('b'), 'half a', 'what was heard is kept');
        c.onSpeechStarted('c'); c.onSpeechStopped('c');
        c.onCompleted('Next.', 'c');
        assert.strictEqual(c.takeAwaitedFinal(), 'Next.');
        assert.strictEqual(c.flush(), null);
    });

    test('a text that never comes holds nothing up, with and without item ids', () => {
        for (const id of [(i) => `i${i}`, () => undefined]) {
            const c = new OpenAITranscriptTurnCoalescer();
            for (let i = 0; i < 40; i++) {
                c.onSpeechStarted(id(i)); c.onSpeechStopped(id(i));
                if (i % 3 === 0) continue;
                c.onCompleted(`turn ${i}`, id(i));
                assert.strictEqual(c.takeAwaitedFinal(), `turn ${i}`);
            }
            assert.strictEqual(c.flush(), null);
        }
    });

    test('the connection ends with two turns waiting: both are kept, in order', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted('a'); c.onSpeechStopped('a'); c.onDelta('One', 'a');
        c.onSpeechStarted('b'); c.onSpeechStopped('b'); c.onDelta('two', 'b');
        assert.strictEqual(c.flush(), 'One two');
        assert.strictEqual(c.flush(), null);
    });

    test('reset clears all pending state', () => {
        const c = new OpenAITranscriptTurnCoalescer();
        c.onSpeechStarted();
        c.onCompleted('orphan');
        c.reset();
        assert.strictEqual(c.flush(), null);
    });
});
