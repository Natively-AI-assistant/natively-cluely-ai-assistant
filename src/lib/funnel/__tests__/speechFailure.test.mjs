import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speechRoute, speechFailureCause, isSpeechFailureCause } from '../speechFailure.mjs';
import { FUNNEL_CATALOG, SPEECH_FAILURE_CAUSES, SPEECH_ROUTES } from '../funnelCatalog.mjs';

test('every speech provider id maps to a route the catalogue accepts', () => {
  const ids = ['none', 'google', 'groq', 'openai', 'deepgram', 'elevenlabs', 'azure', 'ibmwatson', 'soniox', 'qwen', 'nvidia_nim', 'natively', 'local-whisper', 'apple-speech'];
  for (const id of ids) assert.ok(SPEECH_ROUTES.includes(speechRoute(id)), id);
  assert.equal(speechRoute('natively'), 'natively');
  assert.equal(speechRoute('deepgram'), 'own');
  assert.equal(speechRoute('local-whisper'), 'local');
  assert.equal(speechRoute('apple-speech'), 'local');
  assert.equal(speechRoute('none'), 'none');
  assert.equal(speechRoute(undefined), 'none');
});

test('every stop maps to a cause the catalogue accepts', () => {
  assert.equal(speechFailureCause({ kind: 'auth' }), 'auth');
  assert.equal(speechFailureCause({ kind: 'local_unavailable' }), 'local_unavailable');
  assert.equal(speechFailureCause({ kind: 'gave_up', quota: true }), 'quota');
  assert.equal(speechFailureCause({ kind: 'gave_up', quota: false }), 'gave_up');
  assert.equal(speechFailureCause({ kind: 'retry' }), 'gave_up');
  assert.equal(speechFailureCause(undefined), 'gave_up');
  for (const c of ['auth', 'quota', 'gave_up', 'local_unavailable']) assert.ok(isSpeechFailureCause(c));
});

test('the catalogue entries are the lists, with no free text', () => {
  assert.deepEqual(FUNNEL_CATALOG.speech_failed.cause, SPEECH_FAILURE_CAUSES);
  assert.deepEqual(FUNNEL_CATALOG.speech_failed.stt, SPEECH_ROUTES);
  assert.equal(FUNNEL_CATALOG.meeting_ended.transcripts, 'int');
});
