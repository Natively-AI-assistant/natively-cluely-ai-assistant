// src/lib/__tests__/CohereSharedSwitch2026_12_29.test.mjs
//
// What the switch "One copy for both channels" shows (Settings > Audio): the
// user's choice, or the model's own default while nothing was chosen. Nano
// shares by default, the 2B model does not (electron/audio/whisper/cohere/
// sharedWorker.ts), so picking the other model changes the switch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohereSharedInEffect } from '../cohereSharedSwitch.ts';

const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX';
const BIG = 'onnx-community/cohere-transcribe-2.0-ONNX';
const byDefault = [NANO];

test('nothing chosen: on for the models that share by default, off for the others', () => {
  assert.equal(cohereSharedInEffect({ cohereShared: null, cohereSharedByDefault: byDefault }, NANO), true);
  assert.equal(cohereSharedInEffect({ cohereShared: null, cohereSharedByDefault: byDefault }, BIG), false);
});

test('a choice, or the environment variable, holds for both models', () => {
  for (const id of [NANO, BIG]) {
    assert.equal(cohereSharedInEffect({ cohereShared: true, cohereSharedByDefault: byDefault }, id), true);
    assert.equal(cohereSharedInEffect({ cohereShared: false, cohereSharedByDefault: byDefault }, id), false);
  }
});

test('before the main process has answered the switch is off', () => {
  assert.equal(cohereSharedInEffect({}, NANO), false);
});
