// Answers that are written at the same time, and the Stop key (2026-12-25).
//
// The overlay shows a typed question, one from the phone, a Direct Assist answer, a
// button's answer and an Auto Answer side by side, each in its own card. What went wrong:
//
// - A Recap being written when a Direct question was asked was cut and came back whole in a
//   second card; a button pressed during a Direct answer showed nothing, or "Thinking" for good.
// - Stop left the answer of a button or an Auto Answer running: it came back as a second card.
//   While one of those was being written, or when another answer had just ended, the same key
//   wiped the whole chat and the session.
// - A press that another one replaced said "No answer yet", and a phone question that failed,
//   or a typed one that came back empty, stayed on "Thinking" for good.
// - An answer that came in one piece was lost while a typed one was being written.
// - What to answer, Code hint and Brainstorm wait for their screenshot or the page before the
//   engine starts on them, and until then it goes on with the older one: whatever that one
//   still said was dropped, or stood under the later press's heading.
//
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).
// Main's side is played by the test: what it sends, and when its calls return.

import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

const never = () => new Promise(() => {});
const later = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const DIRECT = { getDirectAssistEnabled: async () => true, startDirectAssist: async ({ requestId }) => ({ accepted: true, requestId }) };
const RETURNS = { recap: 'summary', clarify: 'clarification', codeHint: 'hint', brainstorm: 'script', whatToAnswer: 'answer' };
const CALLS = { recap: 'generateRecap', clarify: 'generateClarify', codeHint: 'generateCodeHint', brainstorm: 'generateBrainstorm', whatToAnswer: 'generateWhatToSay' };
const NAMES = { codeHint: 'Code Hint', brainstorm: 'Brainstorming Approaches' };
/** What the engine says with a live answer's words: these two have a name, the others a run's id. */
const about = (button, gen) => (NAMES[button] ? { question: NAMES[button] } : { question: 'q', generationId: gen });

async function overlay(api = {}, more = {}) {
  const calls = {}; // the running call of each button, newest last
  const buttons = Object.fromEntries(Object.entries(CALLS).map(([button, name]) => [name, () => { const call = later(); (calls[button] ??= []).push(call); return call.promise; }]));
  const app = start(code, {
    search: '?window=overlay', ...more,
    api: { getDirectAssistEnabled: async () => false, streamGeminiChat: never, stopLiveAnswer: async () => ({ stoppedThrough: 0 }), resetIntelligence: async () => ({ success: true }), ...buttons, ...api },
  });
  await app.show('Overlay');
  await app.pass(100);
  const input = () => app.find('[data-testid="overlay-chat-input"]');
  const words = (button, token, gen) => app.emit('onIntelligenceTokenBatch', RETURNS[button] === 'summary' || button === 'clarify'
    ? { kind: button, items: [{ token }] }
    : { kind: 'suggested_answer', items: [{ token, confidence: 1, ...about(button, gen) }] });
  let streams = 0;
  return {
    ...app, input, words,
    rows: () => app.all('[data-msg-id]').map((row) => row.textContent),
    resets: () => app.callsTo('resetIntelligence').length,
    stopKey: async () => { await app.emit('onGlobalShortcut', { action: 'resetCancel' }); await app.pass(300); },
    press: async (button) => { await app.emit('onGlobalShortcut', { action: button }); await app.pass(100); },
    /** The whole answer of a button (or of Auto Answer: no call), then its call returns. */
    ends: async (button, text, gen) => {
      if (button === 'recap') await app.emit('onIntelligenceRecap', { summary: text });
      else if (button === 'clarify') await app.emit('onIntelligenceClarify', { clarification: text });
      else await app.emit('onIntelligenceSuggestedAnswer', { answer: text, confidence: 1, ...about(button, gen) });
      await app.act(() => calls[button]?.at(-1)?.resolve({ [RETURNS[button]]: text, question: 'q' }));
      await app.pass(2000);
    },
    /** The nth call of a button returns without an answer. */
    returnsNothing: async (button, more = {}, nth = -1) => { await app.act(() => calls[button].at(nth).resolve({ [RETURNS[button]]: null, question: 'q', ...more })); await app.pass(300); },
    /** Types a question; main's stream for it starts. */
    ask: async (question) => {
      await app.type(input(), question);
      await app.press(input(), 'Enter');
      await app.pass(50);
      const sent = app.callsTo('streamGeminiChat').at(-1);
      if (sent?.[0] !== question) return null;
      const streamId = ++streams;
      await app.emit('onGeminiStreamStarted', { streamId, clientRequestId: sent[3].clientRequestId });
      return {
        words: (token) => app.emit('onGeminiStreamToken', token, { streamId }),
        ends: async () => { await app.emit('onGeminiStreamDone', { streamId }); await app.pass(2000); },
        fails: async () => { await app.emit('onGeminiStreamError', 'fetch failed', { streamId }); await app.pass(300); },
      };
    },
    /** A question from the paired phone. */
    phone: async (streamId, message) => {
      await app.emit('onPhoneMirrorIncomingChat', { message, streamId: String(streamId) });
      return {
        words: (token) => app.emit('onGeminiStreamToken', token, { streamId, source: 'phone' }),
        ends: async () => { await app.emit('onGeminiStreamDone', { streamId, source: 'phone' }); await app.pass(2000); },
        fails: async () => { await app.emit('onGeminiStreamError', 'fetch failed', { streamId: null, source: 'phone-mirror' }); await app.pass(300); },
      };
    },
    /** Types a question that Direct Assist answers. */
    direct: async (question) => {
      await app.type(input(), question);
      await app.press(input(), 'Enter');
      await app.pass(50);
      const { requestId } = app.callsTo('startDirectAssist').at(-1)[0];
      const send = (event) => app.emit('onDirectAssistEvent', { requestId, provider: 'x', ...event });
      await send({ type: 'start', sequence: 0 });
      let sequence = 0;
      return {
        words: (text) => send({ type: 'delta', sequence: ++sequence, text }),
        ends: async (fullText, wait = 2000) => { await send({ type: 'done', sequence, fullText }); await app.pass(wait); },
      };
    },
  };
}
const FAILED = "The request couldn't be completed.";

describe('a button beside a Direct Assist answer', () => {
  test('a Recap being written goes on in its own card and ends there', async () => {
    const app = await overlay(DIRECT);
    await app.press('recap');
    await app.words('recap', 'We moved the launch');
    const direct = await app.direct('Why?');
    await direct.words('The audit slipped.');
    await app.words('recap', ' to the 3rd.');
    await direct.ends('The audit slipped.');
    await app.ends('recap', 'We moved the launch to the 3rd.');
    await app.pass(60_000);
    assert.deepEqual(app.rows(), ['Recap', 'We moved the launch to the 3rd.', 'Why?', 'The audit slipped.']);
    await app.close();
  });

  for (const button of ['recap', 'clarify', 'codeHint', 'brainstorm']) {
    test(`${button} pressed meanwhile shows its answer, or that it failed`, async () => {
      const app = await overlay(DIRECT);
      const direct = await app.direct('Why?');
      await direct.words('The audit');
      await app.press(button);
      await app.words(button, 'Its answer');
      await direct.words(' slipped.');
      await app.ends(button, 'Its answer.');
      assert.deepEqual([app.rows()[1], app.rows().at(-1)], ['The audit slipped.', 'Its answer.'], app.rows().join(' | '));

      await app.press(button);
      await app.emit('onIntelligenceError', { error: 'fetch failed', mode: { codeHint: 'code_hint' }[button] ?? button });
      await app.returnsNothing(button);
      await direct.ends('The audit slipped.');
      assert.ok(app.rows().at(-1).startsWith(FAILED), app.rows().join(' | '));
      assert.ok(!app.rows().some((row) => row.includes('Thinking')), app.rows().join(' | '));
      await app.close();
    });
  }

  for (const button of ['whatToAnswer', 'codeHint', 'brainstorm']) {
    test(`${button} being written is replaced by the Direct question: closed as it stands, no late words`, async () => {
      const app = await overlay(DIRECT);
      // With Direct Assist on "What to answer" goes there itself: this is an Auto Answer.
      if (button !== 'whatToAnswer') await app.press(button);
      await app.words(button, 'Half an answer', 1);
      await app.pass(200);
      const direct = await app.direct('Why?');
      await app.words(button, ' and late words', 1);
      await direct.words('Because.');
      await app.ends(button, 'Half an answer and late words', 1);
      await direct.ends('Because.');
      await app.pass(60_000);
      assert.deepEqual(app.rows().slice(-3), ['Half an answer', 'Why?', 'Because.'], app.rows().join(' | '));
      assert.equal(app.rows().length, button === 'whatToAnswer' ? 3 : 4);
      await app.close();
    });
  }

  test('a corrected Direct answer keeps its correction while a Recap is being written', async () => {
    const app = await overlay(DIRECT);
    const direct = await app.direct('Why?');
    await direct.words('The oudit slipped.');
    await app.press('recap');
    await direct.ends('The audit slipped.');
    await app.pass(60_000);
    assert.equal(app.rows()[1], 'The audit slipped.');
    await app.close();
  });

  test('a button pressed while a finished Direct answer is still being typed out hides no later answer', async () => {
    const app = await overlay(DIRECT);
    const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const direct = await app.direct('Why?');
    await direct.words(text);
    await direct.ends(text, 0);
    await app.press('recap');
    await app.ends('recap', 'The recap.');
    await app.pass(4000);
    await app.ends('auto', 'An Auto Answer.', 7);
    assert.deepEqual(app.rows(), ['Why?', text, 'Recap', 'The recap.', 'An Auto Answer.']);
    await app.close();
  });
});

describe('the Stop key', () => {
  test('during an Auto Answer it ends that answer only; pressed again it resets', async () => {
    const app = await overlay({ stopLiveAnswer: async () => ({ stoppedThrough: 4 }) });
    const typed = await app.ask('An earlier question');
    await typed.words('Its answer.');
    await typed.ends();
    await app.words('auto', 'Half an Auto Answer', 4);
    await app.type(app.input(), 'my next question, half typed');
    await app.stopKey();
    const rows = ['An earlier question', 'Its answer.', 'Half an Auto Answer'];
    assert.deepEqual([app.rows(), app.resets(), app.input().value], [rows, 0, 'my next question, half typed']);

    await app.words('auto', ' and late words', 4);
    await app.ends('auto', 'Half an Auto Answer and late words.', 4);
    assert.deepEqual(app.rows(), rows, 'what the stopped run still sends');
    await app.ends('auto', 'The next Auto Answer.', 5);
    assert.deepEqual(app.rows(), [...rows, 'The next Auto Answer.']);

    await app.stopKey();
    assert.deepEqual([app.rows(), app.resets()], [[], 1]);
    await app.close();
  });

  for (const button of Object.keys(CALLS)) {
    test(`${button}: stopped with and without a word, its answer does not come back`, async () => {
      for (const started of [true, false]) {
        const app = await overlay({ stopLiveAnswer: async () => ({ stoppedThrough: 4 }) });
        await app.press(button);
        if (started) await app.words(button, 'Half an answer', 4);
        await app.pass(200);
        const before = app.rows();
        await app.stopKey();
        await app.words(button, ' goes on', 4);
        await app.ends(button, 'Half an answer goes on.', 4);
        await app.pass(60_000);
        assert.deepEqual(app.rows(), started ? before : before.slice(0, -1), `${started ? 'with' : 'without'} a word`);
        assert.equal(app.resets(), 0);
        await app.close();
      }
    });
  }

  test('a typed answer still being written is stopped, also when another answer ended just before', async () => {
    const app = await overlay();
    const typed = await app.ask('Typed question');
    await typed.words('Half a typed answer');
    await app.press('recap');
    await app.ends('recap', 'The recap.');
    await typed.words(', still going');
    await app.stopKey();
    assert.deepEqual([app.rows(), app.resets()], [['Typed question', 'Half a typed answer, still going', 'Recap', 'The recap.'], 0]);
    await app.close();
  });

  test('when everything is over the first press resets, also after a press that was replaced', async () => {
    const app = await overlay();
    await app.press('recap');
    await app.words('recap', 'Half a recap');
    await app.press('clarify'); // the engine writes one answer at a time
    await app.returnsNothing('recap');
    await app.ends('clarify', 'A question?');
    assert.deepEqual(app.rows(), ['Recap', 'Half a recap', 'Clarify', 'A question?']);
    await app.stopKey();
    assert.deepEqual([app.rows(), app.resets()], [[], 1]);
    await app.close();
  });
});

describe('a press that another one replaced', () => {
  test('"What to answer" leaves no "No answer yet"; one that found nothing still says it', async () => {
    const app = await overlay();
    await app.press('whatToAnswer');
    await app.press('recap');
    await app.returnsNothing('whatToAnswer', { replaced: true });
    await app.ends('recap', 'The recap.');
    assert.deepEqual(app.rows(), ['What should I say?', 'Recap', 'The recap.']);
    await app.press('whatToAnswer');
    await app.returnsNothing('whatToAnswer');
    assert.equal(app.rows().at(-1), 'No answer yet. Wait a few seconds after speech, then try again.');
    await app.close();
  });

  test('a Code hint keeps what it says until the next answer starts; a later word opens no card and does not reach that answer', async () => {
    const app = await overlay();
    await app.press('codeHint');
    await app.words('codeHint', 'Use a set');
    await app.press('whatToAnswer');
    await app.words('codeHint', ' of pairs');
    await app.words('whatToAnswer', 'I would start', 2);
    await app.words('codeHint', ' and a map');
    await app.returnsNothing('codeHint');
    await app.words('whatToAnswer', ' with a set.', 2);
    await app.ends('whatToAnswer', 'I would start with a set.', 2);
    assert.deepEqual(app.rows(), ['Code hint', 'Use a set of pairs', 'What should I say?', 'I would start with a set.']);
    await app.close();
  });

  const LONG = Array.from({ length: 60 }, (_, i) => `word${i}`);
  const LABELS = { whatToAnswer: 'What should I say?', codeHint: 'Code hint', brainstorm: 'Brainstorm' };
  for (const [older, later] of [['whatToAnswer', 'codeHint'], ['whatToAnswer', 'brainstorm'], ['brainstorm', 'codeHint'], ['codeHint', 'whatToAnswer'], ['brainstorm', 'whatToAnswer'], ['auto', 'whatToAnswer'], ['auto', 'codeHint']]) {
    for (const [when, before] of [['before its first word', 0], ['after half of it', 30]]) {
      if (older === 'auto' && !before) continue; // nothing is on screen before its first word
      test(`${older}, then ${later} ${when}: the older one is written to its end in its own card`, async () => {
        const app = await overlay();
        if (older !== 'auto') await app.press(older);
        if (before) await app.words(older, LONG.slice(0, before).join(' '), 1);
        await app.press(later);
        await app.words(older, `${before ? ' ' : ''}${LONG.slice(before).join(' ')}`, 1);
        await app.ends(older, LONG.join(' '), 1);
        const own = older === 'auto' ? [] : [LABELS[older]];
        assert.deepEqual(app.rows(), [...own, LONG.join(' '), LABELS[later], 'Thinking']);
        await app.words(later, 'The later', 2);
        await app.ends(later, 'The later answer.', 2);
        assert.deepEqual(app.rows(), [...own, LONG.join(' '), LABELS[later], 'The later answer.']);
        await app.close();
      });
    }
  }

  test('a Code hint still reading its screenshot when a later answer is already done: it comes, in its place', async () => {
    const app = await overlay();
    await app.press('codeHint');
    await app.press('whatToAnswer');
    await app.words('whatToAnswer', 'I would', 1);
    await app.ends('whatToAnswer', 'I would sort first.', 1);
    assert.deepEqual(app.rows(), ['Code hint', 'Thinking', 'What should I say?', 'I would sort first.']);
    await app.words('codeHint', 'Sort');
    await app.ends('codeHint', 'Sort by the end time.');
    assert.deepEqual(app.rows(), ['Code hint', 'Sort by the end time.', 'What should I say?', 'I would sort first.']);
    await app.close();
  });

  // An Auto Answer is written in a card of its own while the press reads its screenshot, and
  // the engine then replaces it. One late word of it closed the hint's card for good, and its
  // discard took the text away that was being read.
  for (const button of ['codeHint', 'brainstorm']) {
    for (const events of [['first word', 'late word', 'discard', 'end'], ['discard', 'first word', 'late word', 'end'], ['discard', 'end', 'late word'], ['end', 'late word', 'discard']]) {
      test(`${button} replaces an Auto Answer that is on screen (${events.join(', ')}): it is whole, and those words stay`, async () => {
        const app = await overlay();
        await app.press(button);
        await app.words('auto', LONG.slice(0, 30).join(' '), 1);
        await app.pass(2000);
        assert.deepEqual(app.rows(), [LABELS[button], 'Thinking', LONG.slice(0, 30).join(' ')]);
        for (const event of events) {
          if (event === 'first word') await app.words(button, 'Sort by');
          else if (event === 'late word') await app.words('auto', ' and one more', 1);
          else if (event === 'discard') await app.emit('onIntelligenceSuggestedAnswerDiscard', { reason: 'superseded', generationId: 1 });
          else await app.ends(button, 'Sort by the end time.');
        }
        await app.pass(2000);
        assert.deepEqual(app.rows(), [LABELS[button], 'Sort by the end time.', LONG.slice(0, 30).join(' ')]);
        await app.close();
      });
    }

    test(`${button} that waited behind an Auto Answer is written word by word, not only shown at its end`, async () => {
      const app = await overlay();
      await app.press(button);
      await app.words('auto', LONG.slice(0, 30).join(' '), 1);
      await app.pass(2000);
      for (const [token, shown] of [['Sort', 'Sort'], [' by the', 'Sort by the'], [' end time.', 'Sort by the end time.']]) {
        await app.words(button, token);
        await app.pass(500);
        assert.deepEqual(app.rows(), [LABELS[button], shown, LONG.slice(0, 30).join(' ')]);
      }
      await app.close();
    });

    test(`while ${button} waits, an Auto Answer that another one replaces goes, as always`, async () => {
      const app = await overlay();
      await app.press(button);
      await app.words('auto', LONG.slice(0, 30).join(' '), 1);
      await app.emit('onIntelligenceSuggestedAnswerDiscard', { reason: 'superseded', generationId: 1, byAutoAnswer: true });
      await app.pass(300);
      assert.deepEqual(app.rows(), [LABELS[button], 'Thinking']);
      await app.words('auto', 'The second one', 2);
      await app.ends('auto', 'The second one.', 2);
      await app.ends(button, 'Sort by the end time.');
      assert.deepEqual(app.rows(), [LABELS[button], 'Sort by the end time.', 'The second one.']);
      await app.close();
    });
  }

  test('"What to answer" that gives way: the Auto Answer in its card is written to its end there', async () => {
    const app = await overlay();
    await app.press('whatToAnswer');
    await app.press('brainstorm');
    await app.words('auto', LONG.slice(0, 30).join(' '), 2);
    await app.returnsNothing('whatToAnswer', { replaced: true, gaveWay: true });
    await app.words('auto', ` ${LONG.slice(30).join(' ')}`, 2);
    await app.returnsNothing('brainstorm');
    await app.ends('auto', LONG.join(' '), 2);
    assert.deepEqual(app.rows(), ['What should I say?', LONG.join(' '), 'Brainstorm']);
    await app.close();
  });

  test('one that fails before its first word says so', async () => {
    const app = await overlay();
    await app.press('codeHint');
    await app.press('whatToAnswer');
    await app.emit('onIntelligenceError', { mode: 'code_hint', error: 'fetch failed' });
    await app.returnsNothing('codeHint');
    await app.ends('whatToAnswer', 'I would sort first.', 1);
    const [label, ...rest] = app.rows();
    assert.equal(label, 'Code hint');
    assert.deepEqual(rest.slice(0, 2), ['What should I say?', 'I would sort first.']);
    assert.equal(rest.length, 3);
    assert.match(rest[2], /couldn.t|could not|unreachable/i);
    await app.close();
  });

  test('Stop ends both, and nothing comes back', async () => {
    const app = await overlay({ stopLiveAnswer: async () => ({ stoppedThrough: 3 }) });
    await app.words('auto', 'Half an answer', 1);
    await app.press('whatToAnswer');
    await app.press('codeHint');
    await app.stopKey();
    assert.deepEqual(app.rows(), ['Half an answer', 'What should I say?', 'Code hint']);
    await app.words('auto', ' goes on', 1);
    await app.words('whatToAnswer', 'Late', 2);
    await app.words('codeHint', 'Late');
    await app.pass(60_000);
    assert.deepEqual([app.rows(), app.resets()], [['Half an answer', 'What should I say?', 'Code hint'], 0]);
    await app.close();
  });

  // The engine writes one answer at a time: a press that was still waiting for its page or
  // its screenshot ended the answer of a button pressed after it in the middle.
  describe('one still waiting here when a later button is being answered', () => {
    const BETA = { id: 'custom:bbbbbbbb', name: 'Beta', prompt: 'Do beta', instruction: '', screenshot: true };
    const waiting = async () => {
      const page = later(); const shot = later(); const beta = later();
      const app = await overlay({ phoneMirrorRequestAutoContext: () => page.promise, takeScreenshot: () => shot.promise, generateCustomButton: () => beta.promise });
      await app.emit('onOverlayCustomButtonsChanged', [BETA]);
      await app.emit('onOverlayButtonOrderChanged', [BETA.id, 'recap']);
      return {
        ...app, beta,
        pageComes: async () => { await app.act(() => page.resolve({ attached: false })); await app.pass(300); },
        shotComes: async () => { await app.act(() => shot.resolve({ path: '/shots/1.png', preview: '' })); await app.pass(300); },
        pressBeta: async () => { await app.click(app.all('button').find((button) => /Beta/.test(button.textContent))); await app.pass(100); },
      };
    };

    test('What to answer gives way after an Auto Answer began in its card: one card, whole', async () => {
      const app = await waiting();
      await app.press('whatToAnswer');
      await app.press('recap');
      await app.words('auto', LONG.slice(0, 30).join(' '), 2);
      await app.pageComes();
      await app.words('auto', ` ${LONG.slice(30).join(' ')}`, 2);
      await app.ends('auto', LONG.join(' '), 2);
      assert.deepEqual(app.rows().filter((row) => row.includes('word1')), [LONG.join(' ')], app.rows().join(' | '));
      assert.equal(app.callsTo('generateWhatToSay').length, 0);
      await app.close();
    });

    for (const [what, press, comes, call, label] of [
      ['What to answer, for the page', (app) => app.press('whatToAnswer'), 'pageComes', 'generateWhatToSay', 'What should I say?'],
      ['a button of the user\'s own, for its screenshot', (app) => app.pressBeta(), 'shotComes', 'generateCustomButton', 'Beta'],
    ]) {
      test(`${what}: it gives way`, async () => {
        const app = await waiting();
        await press(app);
        await app.press('recap');
        await app.words('recap', 'The first half');
        await app[comes]();
        await app.words('recap', ' and the second.');
        await app.ends('recap', 'The first half and the second.');
        assert.deepEqual(app.rows(), [label, 'Recap', 'The first half and the second.']);
        assert.equal(app.callsTo(call).length, 0, 'the engine is not asked');
        await press(app);
        await app[comes]();
        assert.equal(app.callsTo(call).length, 1, 'the next press is a new one');
        await app.close();
      });

      test(`${what}: it is answered when the later one is done`, async () => {
        const app = await waiting();
        await press(app);
        await app.press('recap');
        await app.ends('recap', 'The recap.');
        await app[comes]();
        assert.equal(app.callsTo(call).length, 1);
        await app.close();
      });
    }

    test('two that wait are both asked for', async () => {
      const app = await waiting();
      await app.press('whatToAnswer');
      await app.pressBeta();
      await app.pageComes();
      assert.equal(app.callsTo('generateWhatToSay').length, 1);
      await app.shotComes();
      assert.equal(app.callsTo('generateCustomButton').length, 1);
      await app.close();
    });
  });

  test('the check of its code and a card of advice reach the older one too', async () => {
    const app = await overlay();
    await app.words('auto', 'Half', 1);
    await app.press('whatToAnswer');
    await app.ends('auto', 'Half an answer.', 1);
    await app.emit('onIntelligenceCodeCorrection', { generationId: 1, answer: 'The corrected answer.', note: 'x', reVerified: true });
    await app.pass(500);
    assert.match(app.rows()[0], /The corrected answer\./);
    await app.press('codeHint');
    await app.emit('onIntelligenceNegotiationCoaching', { payload: { tacticalNote: 'Wait.', exactScript: 'I would like to hear yours first.', showSilenceTimer: false, phase: 'x', theirOffer: null, yourTarget: null, currency: 'USD' } });
    await app.pass(300);
    // The card is a premium component and empty on this page; a row without it says "Thinking".
    assert.deepEqual(app.rows().slice(1), ['What should I say?', '', 'Code hint', 'Thinking']);
    await app.close();
  });

  test('a "What to answer" that failed leaves its failure and no "Thinking"', async () => {
    const app = await overlay();
    await app.press('whatToAnswer');
    await app.emit('onIntelligenceError', { error: 'fetch failed', mode: 'what_to_say' });
    await app.ask('A question');
    await app.returnsNothing('whatToAnswer', { answer: 'Could you repeat that?' }); // main's own sentence, not shown
    const [press, failure, question, waiting, ...more] = app.rows();
    assert.deepEqual([press, failure.startsWith(FAILED), question, waiting, more], ['What should I say?', true, 'A question', 'Thinking', []], app.rows().join(' | '));
    await app.close();
  });
});

describe('each answer under its own question', () => {
  test('a Code hint stays under its card when something else is asked before its first word', async () => {
    const app = await overlay();
    await app.press('codeHint');
    const typed = await app.ask('Typed question');
    await typed.words('Typed answer.');
    await typed.ends();
    assert.deepEqual(app.rows(), ['Code hint', 'Thinking', 'Typed question', 'Typed answer.']);
    await app.ends('codeHint', 'Use a set.');
    assert.deepEqual(app.rows(), ['Code hint', 'Use a set.', 'Typed question', 'Typed answer.']);
    await app.close();
  });

  test('a slow answer keeps its place past half a minute', async () => {
    const app = await overlay();
    const slow = await app.ask('Slow question');
    const quick = await app.ask('Quick question');
    await quick.words('Quick answer.');
    await quick.ends();
    await app.pass(45_000);
    assert.deepEqual(app.rows(), ['Slow question', 'Thinking', 'Quick question', 'Quick answer.']);
    await slow.words('Slow answer.');
    await slow.ends();
    assert.deepEqual(app.rows(), ['Slow question', 'Slow answer.', 'Quick question', 'Quick answer.']);
    await app.close();
  });

  test('an answer in one piece is shown while a typed one is being written', async () => {
    const app = await overlay();
    const typed = await app.ask('Typed question');
    await typed.words('Half a typed answer');
    await app.ends('auto', 'An Auto Answer in one piece.', 3);
    await typed.words(' and its end.');
    await typed.ends();
    assert.deepEqual(app.rows(), ['Typed question', 'Half a typed answer and its end.', 'An Auto Answer in one piece.']);
    await app.close();
  });

  test('a typed question whose AI returned nothing says so, and one that failed says it in its own card', async () => {
    const app = await overlay();
    const empty = await app.ask('First');
    await empty.ends();
    assert.equal(app.rows().length, 2);
    assert.doesNotMatch(app.rows()[1], /Thinking/);
    assert.match(app.rows()[1], /returned an empty answer|couldn't be completed/);

    const failing = await app.ask('Second');
    const good = await app.ask('Third');
    await good.words('Good answer.');
    await failing.fails();
    await good.ends();
    assert.ok(app.rows()[3].startsWith(FAILED), app.rows().join(' | '));
    assert.deepEqual(app.rows().slice(4), ['Third', 'Good answer.']);
    await app.close();
  });
});

// A fast model is done seconds before its text is typed out (about 330 characters a second), and
// the second of two questions in a row starts right then. Its words went into the row of the first
// answer, and its final text then replaced that row.
describe('an Auto Answer that starts while the answer before it is still being typed out', () => {
  const FIRST = `${Array.from({ length: 200 }, (_, i) => `first${i}`).join(' ')} END1.`;
  const chunks = FIRST.match(/.{1,40}/gs);
  for (const [button, gen] of [['auto', 1], ['codeHint', undefined]]) {
    test(`after ${button === 'auto' ? 'another Auto Answer' : 'a Code hint'}: both stay, word by word or in one piece`, async () => {
      for (const inOnePiece of [false, true]) {
        const app = await overlay({}, { reducedMotion: false });
        if (button !== 'auto') await app.press(button);
        for (const chunk of chunks) await app.words(button, chunk, gen);
        await app.emit('onIntelligenceSuggestedAnswer', { answer: FIRST, question: NAMES[button] ?? 'q', confidence: 1, generationId: gen });
        await app.pass(200);
        const answers = () => app.rows().filter((row) => row !== 'Code hint');
        assert.ok(answers()[0].startsWith('first0 ') && !answers()[0].includes('END1.'), 'the first is still being typed out');
        const both = (when) => {
          const [first, second, ...more] = answers();
          assert.ok(first.includes('first0 ') && first.endsWith('END1.'), `${when}, the first: ${first.slice(0, 40)} … ${first.slice(-40)}`);
          assert.ok(second?.startsWith('Second') && more.length === 0, `${when}, the second: ${second}`);
        };
        if (!inOnePiece) {
          await app.words('auto', 'Second ans', 2);
          await app.pass(200);
          both('at its first words');
          await app.words('auto', 'wer, whole.', 2);
        }
        await app.ends('auto', 'Second answer, whole.', 2);
        both('at its end');
      }
    });
  }
});

describe('a question from the phone', () => {
  test('is written beside a typed one, whichever came first', async () => {
    const app = await overlay();
    const typed = await app.ask('Typed 1');
    const phone = await app.phone(50, 'Phone 1');
    await phone.words('Phone answer');
    await typed.words('Typed answer');
    const second = await app.ask('Typed 2');
    await phone.words(' and its end.');
    await phone.ends();
    await typed.words(' and its end.');
    await typed.ends();
    await second.words('Second.');
    await second.ends();
    assert.deepEqual(app.rows(), ['Typed 1', 'Typed answer and its end.', 'Phone 1', 'Phone answer and its end.', 'Typed 2', 'Second.']);
    await app.close();
  });

  test('says that it failed; stopped, its late words open no card', async () => {
    const app = await overlay();
    const failing = await app.phone(50, 'Phone 1');
    await failing.fails();
    assert.ok(app.rows()[1].startsWith(FAILED), app.rows().join(' | '));

    const stopped = await app.phone(51, 'Phone 2');
    await stopped.words('Half an answer');
    await app.stopKey();
    await stopped.words(' and late words');
    await stopped.ends();
    assert.deepEqual([app.rows().slice(2), app.resets()], [['Phone 2', 'Half an answer'], 0]);
    await app.close();
  });

  test('one that ends without a word does not stay on "Thinking"', async () => {
    const app = await overlay();
    const phone = await app.phone(50, 'Phone 1');
    await phone.ends();
    assert.doesNotMatch(app.rows().join(' | '), /Thinking/);
    await app.close();
  });
});
