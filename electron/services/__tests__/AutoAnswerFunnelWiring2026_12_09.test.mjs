// 2026-12-09. Auto Answer is counted on meeting_ended for every install
// (src/lib/funnel/autoAnswerMeeting.mjs, via FunnelTelemetry). Source pins: the
// engine host in main.ts is too entangled to drive here; the counting and the
// FunnelTelemetry fields are tested by behaviour elsewhere. No platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const main = readFileSync(path.join(root, 'electron/main.ts'), 'utf8');

test('every engine event reaches the funnel counter, with the mode on a candidate, after the Pro usage rows', () => {
  const at = main.indexOf('this.autoAnswerUsage.observe(event);');
  const funnel = main.indexOf("funnelTelemetry.autoAnswerEvent(event, event.name === 'auto_answer_candidate' ? { mode: this.autoAnswerModeLabel(), model: () => this.autoAnswerModelVariant() } : undefined);", at);
  assert.ok(at > 0 && funnel > at && funnel - at < 400, 'right after observe, in the same hook');
});

test('the on-device decider, first words, discards and manual presses are counted too', () => {
  assert.match(main, /funnelTelemetry\.autoAnswerDecided\(event\);/);
  assert.equal(main.split('this.funnelAutoAnswerShown();').length - 1, 2, 'the final answer and each token batch');
  assert.match(main, /'suggested_answer_discard'[\s\S]{0,200}funnelTelemetry\.autoAnswerDiscarded\(\)/);
  const press = main.slice(main.indexOf('public onManualWhatToAnswer(): number {'));
  assert.ok(press.indexOf('funnelTelemetry.autoAnswerManualPress(this.isAutoAnswerActive(), ') < press.indexOf('return this.simpleAutoAnswer.onManualAnswerStarted('), 'counted before the engine resets, with whether Auto Answer is on');
  assert.match(main, /private autoAnswerModelVariant\(\): string \| null \{[\s\S]{0,200}s\.state === 'installed' \? s\.variant : null;/);
});

test('counting never reaches the meeting or the answer: each call has its own try', () => {
  for (const call of ['autoAnswerDecided(event)', 'autoAnswerManualPress(this.isAutoAnswerActive(), ', 'autoAnswerDiscarded()', 'autoAnswerShown()']) {
    const i = main.indexOf(call);
    assert.ok(i > 0, call);
    assert.ok(main.lastIndexOf('try {', i) > i - 120, `${call} inside a try`);
  }
});
