import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IDLE_SUPPRESSION,
  isClampToBottom,
  suppressionKeyForArm,
  isAutoScrollSuppressed,
  detectExternalUpwardScroll,
  shouldArmFromWheel,
  canScrollUp,
  ANSWER_START_TOP_GAP_PX,
  answerStartFollowTarget,
  answerStartHoldState,
  detectExternalDownwardScroll,
} from '../scrollFollow.mjs';

describe('suppressionKeyForArm', () => {
  test('keys suppression to the streaming message id while a stream is live', () => {
    assert.equal(suppressionKeyForArm('msg-7'), 'msg-7');
  });

  // Regression: arming with a null streaming id used to store null, which the
  // suppression check reads as "not suppressed" — so a scroll-up in a finished
  // chat (or before the first token) armed nothing and the next message
  // update yanked the user back down.
  test('never returns null when idle — it must still read as armed', () => {
    const key = suppressionKeyForArm(null);
    assert.notEqual(key, null);
    assert.equal(key, IDLE_SUPPRESSION);
  });
});

describe('isAutoScrollSuppressed', () => {
  test('null suppression id is never suppressed', () => {
    assert.equal(isAutoScrollSuppressed(null), false);
  });

  test('suppressed once armed for a live stream', () => {
    assert.equal(isAutoScrollSuppressed('a'), true);
  });

  test('an idle arm is suppressed too', () => {
    assert.equal(isAutoScrollSuppressed(IDLE_SUPPRESSION), true);
  });

  // #723: a new stream no longer lifts the hold by itself. An Auto Answer the
  // reader did not ask for leaves the view where it is; the actions the user
  // starts lift it explicitly (pinned in OverlayAutoScrollWiring2026_09_29).
  test('no stream id argument: a later stream cannot lift the hold', () => {
    assert.equal(isAutoScrollSuppressed.length, 1);
  });
});

describe('detectExternalUpwardScroll', () => {
  test('scrollTop below where we last left it is somebody else scrolling up', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 300, lastScrollTop: 500, maxScroll: 500 }),
      true,
    );
  });

  test('scrollTop where we left it is not an interrupt', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 500, lastScrollTop: 500, maxScroll: 500 }),
      false,
    );
  });

  test('a sub-pixel wobble is not an interrupt', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 499.4, lastScrollTop: 500, maxScroll: 500 }),
      false,
    );
  });

  // The browser clamps scrollTop down on its own when content shrinks (a code
  // block collapsing, finalize re-rendering shorter). That is not the user.
  test('a native clamp after the content shrank is not an interrupt', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 320, lastScrollTop: 500, maxScroll: 320 }),
      false,
    );
  });

  test('content that grew since the last write is not an interrupt', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 500, lastScrollTop: 500, maxScroll: 900 }),
      false,
    );
  });

  test('scrolling up when the content also grew is still an interrupt', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 380, lastScrollTop: 500, maxScroll: 900 }),
      true,
    );
  });
});

describe('shouldArmFromWheel', () => {
  const scrollable = { scrollTop: 400, scrollHeight: 1000, clientHeight: 500 };

  test('arms on an upward vertical wheel over a scrollable, scrolled container', () => {
    assert.equal(shouldArmFromWheel({ deltaX: 0, deltaY: -40, ...scrollable }), true);
  });

  // Regression guard kept from scrollInterruptDecision: auto-follow leaves the
  // view at the very bottom, and a wheel-up from exactly there must still arm.
  test('arms from exactly the bottom', () => {
    assert.equal(
      shouldArmFromWheel({ deltaX: 0, deltaY: -3, scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }),
      true,
    );
  });

  test('ignores a downward wheel', () => {
    assert.equal(shouldArmFromWheel({ deltaX: 0, deltaY: 40, ...scrollable }), false);
  });

  test('ignores a wheel that is mostly horizontal (code-block swipe jitter)', () => {
    assert.equal(shouldArmFromWheel({ deltaX: 80, deltaY: -6, ...scrollable }), false);
  });

  test('ignores a container with nothing to scroll', () => {
    assert.equal(
      shouldArmFromWheel({ deltaX: 0, deltaY: -40, scrollTop: 0, scrollHeight: 300, clientHeight: 300 }),
      false,
    );
  });

  test('ignores a wheel-up at the very top — nothing can move', () => {
    assert.equal(
      shouldArmFromWheel({ deltaX: 0, deltaY: -40, scrollTop: 0, scrollHeight: 1000, clientHeight: 500 }),
      false,
    );
  });
});

describe('canScrollUp', () => {
  test('true when scrolled below the top of a scrollable container', () => {
    assert.equal(canScrollUp({ scrollTop: 120, scrollHeight: 1000, clientHeight: 500 }), true);
  });

  test('false at the very top', () => {
    assert.equal(canScrollUp({ scrollTop: 0, scrollHeight: 1000, clientHeight: 500 }), false);
  });

  // A chat that fits its viewport has nowhere to go: arming there would hold
  // the next row back and raise a pill on something that is not scrolled.
  test('false when the content fits', () => {
    assert.equal(canScrollUp({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }), false);
    assert.equal(canScrollUp({ scrollTop: 0.4, scrollHeight: 300.5, clientHeight: 300 }), false);
  });
});

// Regression (found by streaming prose-then-code through the real overlay with
// no user input): the viewport grew 335 -> 560px while the answer streamed, the
// browser clamped scrollTop down to fit, content grew again in the same frames,
// and the "moved up without us" check read the clamp as the user scrolling up.
describe('a viewport resize is never the user', () => {
  test('detectExternalUpwardScroll ignores a frame where the viewport height changed', () => {
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 256, lastScrollTop: 278, maxScroll: 259, viewportResized: true }),
      false,
    );
    assert.equal(
      detectExternalUpwardScroll({ scrollTop: 256, lastScrollTop: 278, maxScroll: 259, viewportResized: false }),
      true,
    );
  });
});

describe('isClampToBottom (2026-12-13)', () => {
  test('a drop that lands on the new bottom is the browser clamping, not the user', () => {
    // last write 827 at max 827; a row above shrank 12px, scrollTop clamped to 815
    assert.equal(isClampToBottom({ scrollTop: 815, lastScrollTop: 827, scrollHeight: 1375, clientHeight: 560 }), true);
    // fractional positions (125% scaling on Windows) still count
    assert.equal(isClampToBottom({ scrollTop: 814.5, lastScrollTop: 827, scrollHeight: 1375, clientHeight: 560 }), true);
  });
  test('a scroll-up leaves the view above the bottom, so it is not a clamp', () => {
    assert.equal(isClampToBottom({ scrollTop: 800, lastScrollTop: 827, scrollHeight: 1387, clientHeight: 560 }), false);
  });
  test('moving down or staying put is never a clamp (so a scroll back down still resumes)', () => {
    assert.equal(isClampToBottom({ scrollTop: 827, lastScrollTop: 827, scrollHeight: 1387, clientHeight: 560 }), false);
    assert.equal(isClampToBottom({ scrollTop: 840, lastScrollTop: 827, scrollHeight: 1400, clientHeight: 560 }), false);
  });
});

// Issue #854: Settings › Overlay › "Keep the answer's start in view".
describe('answerStartFollowTarget', () => {
  test('nothing held: the bottom, exactly as without the option', () => {
    assert.equal(answerStartFollowTarget({ maxScroll: 900, anchorTop: null }), 900);
  });

  test('follows the bottom while the answer still fits below its start', () => {
    // Row top at 1000: parking it at the top would be scrollTop 976, past the bottom.
    assert.equal(answerStartFollowTarget({ maxScroll: 700, anchorTop: 1000 }), 700);
  });

  test('stops at the first line, clear of the top fade, once the answer outgrows the view', () => {
    assert.equal(ANSWER_START_TOP_GAP_PX, 24);
    assert.equal(answerStartFollowTarget({ maxScroll: 2400, anchorTop: 1000 }), 976);
  });

  test('never above the top, and an empty scroller stays at 0', () => {
    assert.equal(answerStartFollowTarget({ maxScroll: 2400, anchorTop: 10 }), 0);
    assert.equal(answerStartFollowTarget({ maxScroll: -3, anchorTop: 10 }), 0);
    assert.equal(answerStartFollowTarget({ maxScroll: -3, anchorTop: null }), 0);
  });

  test('a non-finite anchor falls back to the bottom', () => {
    assert.equal(answerStartFollowTarget({ maxScroll: 500, anchorTop: Number.NaN }), 500);
  });
});

describe('answerStartHoldState', () => {
  test('none without a hold', () => {
    assert.equal(answerStartHoldState({ holdId: null, streamingId: 'a' }), 'none');
    assert.equal(answerStartHoldState({ holdId: null, streamingId: null }), 'none');
  });

  test('active while the held answer streams, and after it finished', () => {
    assert.equal(answerStartHoldState({ holdId: 'a', streamingId: 'a' }), 'active');
    assert.equal(answerStartHoldState({ holdId: 'a', streamingId: null }), 'active');
  });

  test('stale once another answer streams (an Auto Answer is followed as usual)', () => {
    assert.equal(answerStartHoldState({ holdId: 'a', streamingId: 'b' }), 'stale');
  });
});

describe('detectExternalDownwardScroll', () => {
  test('a rise above our last write is the reader', () => {
    assert.equal(detectExternalDownwardScroll({ scrollTop: 520, lastScrollTop: 500 }), true);
  });

  test('our own position, or within the tolerance, is not', () => {
    assert.equal(detectExternalDownwardScroll({ scrollTop: 500, lastScrollTop: 500 }), false);
    assert.equal(detectExternalDownwardScroll({ scrollTop: 502, lastScrollTop: 500 }), false);
    assert.equal(detectExternalDownwardScroll({ scrollTop: 400, lastScrollTop: 500 }), false);
  });

  test('a frame where the viewport resized is not judged', () => {
    assert.equal(detectExternalDownwardScroll({ scrollTop: 600, lastScrollTop: 500, viewportResized: true }), false);
  });
});
