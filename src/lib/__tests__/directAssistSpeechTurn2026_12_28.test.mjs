// Which spoken words a Direct Assist press sends as its question (2026-12-28).
//
// A press used to send the last four pieces of meeting audio whatever had been
// answered, so every answer started again from the first question. These tests
// drive the real tracker with the lines of that meeting.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDirectAssistSpeechTurn } from '../directAssistSpeechTurn.mjs';
import { isQuestionShapedUserLine, isEchoOfOtherPartyQuestion } from '../../../electron/llm/userSpokenQuestion.ts';

const Q1 = 'Can you introduce yourself?';
const Q2 = 'Why are you interested in this role?';
const Q3 = 'How do you handle urgent shortages?';

/** The same rule the overlay passes in, without the clock. */
const isOwnQuestion = (line, others) => isQuestionShapedUserLine(line.text)
  && !isEchoOfOtherPartyQuestion(line.text, others.map((o) => o.text).join('\n'));

function meeting() {
  const turn = createDirectAssistSpeechTurn({ isOwnQuestion });
  return {
    turn,
    they: (text) => turn.hear({ speaker: 'interviewer', text, final: true }),
    theyStart: (text) => turn.hear({ speaker: 'interviewer', text, final: false }),
    me: (text) => turn.hear({ speaker: 'user', text, final: true }),
    press: () => turn.take().request,
  };
}

describe('only what has not been answered is sent', () => {
  test('a second press sends the second question alone', () => {
    const m = meeting();
    m.they(Q1);
    assert.equal(m.press(), Q1);
    m.they(Q2);
    assert.equal(m.press(), Q2);
  });

  test('two questions asked since the last press go out together', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.they("What's your strength?");
    m.they('And the weakness?');
    assert.equal(m.press(), "What's your strength?  ·  And the weakness?");
  });

  test('a long stretch without a press still sends only the latest four pieces', () => {
    const m = meeting();
    for (const s of ['One thing.', 'Second thing.', 'Third thing.', 'Fourth thing.', Q3]) m.they(s);
    assert.equal(m.press(), `Second thing.  ·  Third thing.  ·  Fourth thing.  ·  ${Q3}`);
  });

  test('pressing again with nothing new asks the latest question again, not the older ones', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.they(Q2);
    m.press();
    assert.equal(m.press(), Q2);
  });

  test('nothing heard gives nothing', () => {
    assert.equal(meeting().press(), '');
  });

  test('a new meeting starts empty', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.turn.reset();
    assert.equal(m.press(), '');
  });
});

describe('a press while the interviewer is still talking', () => {
  test('the unfinished words are sent', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.theyStart('why are you interested in this role');
    assert.equal(m.press(), 'why are you interested in this role');
  });

  test('the finished text of a line already answered is not a new question', () => {
    const m = meeting();
    m.theyStart('why are you interested in this role');
    m.press();
    m.they(Q2);
    m.they(Q3);
    assert.equal(m.press(), Q3);
  });

  test('a question that went on after the press is sent whole', () => {
    const m = meeting();
    m.theyStart('How do you handle');
    m.press();
    m.they(Q3);
    assert.equal(m.press(), Q3);
  });

  test('one more word at the end is enough to count as new', () => {
    const m = meeting();
    m.theyStart('what is your experience with running production services in');
    m.press();
    m.they('What is your experience with running production services in Kubernetes?');
    assert.equal(m.press(), 'What is your experience with running production services in Kubernetes?');
  });

  test('a language written without spaces', () => {
    const m = meeting();
    m.theyStart('请介绍一下你自己');
    m.press();
    m.they('请介绍一下你自己。');
    m.they('你为什么想加入我们？');
    assert.equal(m.press(), '你为什么想加入我们？');
  });
});

describe('the speech service sends a line twice', () => {
  test('a repeated final is not a new question', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.they(Q1);
    m.they(Q2);
    assert.equal(m.press(), Q2);
  });

  test('a final that grew replaces the shorter one', () => {
    const m = meeting();
    m.they('How do you handle');
    m.they(Q3);
    assert.equal(m.press(), Q3);
  });

  test('an answered final that grew is a question again', () => {
    const m = meeting();
    m.they('How do you handle');
    m.press();
    m.they(Q3);
    assert.equal(m.press(), Q3);
  });
});

describe('a question asked on the microphone', () => {
  test('is sent when the other side has said nothing new', () => {
    const m = meeting();
    m.they(Q2);
    m.press();
    m.me("What's your strength?");
    m.me('And the weakness?');
    assert.equal(m.press(), "What's your strength?  ·  And the weakness?");
  });

  test('is sent when nobody else has spoken', () => {
    const m = meeting();
    m.me('How many rounds of interviews are there?');
    assert.equal(m.press(), 'How many rounds of interviews are there?');
  });

  test("never replaces the interviewer's unanswered question", () => {
    const m = meeting();
    m.they(Q2);
    m.me('How many rounds of interviews are there?');
    assert.equal(m.press(), Q2);
  });

  test('reading the answer aloud is not a question', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.me("Sure, I'm Alex, a material planner with nine years in electronics.");
    assert.equal(m.press(), Q1);
    m.they(Q2);
    assert.equal(m.press(), Q2);
  });

  test("saying the interviewer's question back is not a question", () => {
    const m = meeting();
    m.they('How long is your sprint typically?');
    m.press();
    m.me('Like, how long is your sprint?');
    assert.equal(m.press(), 'How long is your sprint typically?');
  });
});

describe('Auto Answer answered a question by itself', () => {
  test('that question and the ones before it are not sent again', () => {
    const m = meeting();
    m.they(Q1);
    m.they(Q3);
    m.turn.answered(Q3);
    m.they(Q2);
    assert.equal(m.press(), Q2);
  });

  test('a question asked while it was answering is still sent', () => {
    const m = meeting();
    m.they(Q3);
    m.they(Q2);
    m.turn.answered('How do you handle urgent shortages');
    assert.equal(m.press(), Q2);
  });

  test('a press right after it asks the same question again', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.they(Q3);
    m.turn.answered(Q3);
    assert.equal(m.press(), Q3);
  });

  test('an answer to something never heard changes nothing', () => {
    const m = meeting();
    m.they(Q1);
    m.turn.answered('What to Answer');
    m.turn.answered('');
    assert.equal(m.press(), Q1);
  });
});

describe('a press that got no answer', () => {
  test('its question goes out again with the next one', () => {
    const m = meeting();
    m.they(Q1);
    m.press();
    m.they(Q3);
    const failed = m.turn.take();
    m.turn.unanswered(failed.id);
    m.they(Q2);
    assert.equal(m.press(), `${Q3}  ·  ${Q2}`);
  });

  test('an older failed press cannot bring back what a newer one answered', () => {
    const m = meeting();
    m.they(Q1);
    const old = m.turn.take();
    m.they(Q2);
    m.press();
    m.turn.unanswered(old.id);
    m.they(Q3);
    assert.equal(m.press(), Q3);
  });
});

test('a very long meeting keeps working and stays small', () => {
  const m = meeting();
  for (let i = 0; i < 1000; i++) { m.they(`Statement number ${i} about the project.`); if (i % 7 === 0) m.press(); }
  m.press();
  m.they(Q2);
  assert.equal(m.press(), Q2);
  assert.ok(m.turn.size() <= 200, `kept ${m.turn.size()} lines`);
});
