// 2026-12-24: when two pieces of a Hindi transcript were joined, a word could go missing. The
// words are compared without punctuation, and the vowel signs were taken off with it, so
// "है" and "हो" compared as the same word and the second one was dropped as a repeat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeTranscriptChunks } from '../transcriptMerge.mjs';

test('words that differ only in the vowel sign are different words', () => {
  assert.equal(mergeTranscriptChunks('क्या यह सही है', 'हो सकता है कल'), 'क्या यह सही है हो सकता है कल');
  assert.equal(mergeTranscriptChunks('मुझे काम करना है', 'ही नहीं'), 'मुझे काम करना है ही नहीं');
});

test('a word that is really repeated is still said once, with or without punctuation', () => {
  assert.equal(mergeTranscriptChunks('क्या यह सही है', 'है ना'), 'क्या यह सही है ना');
  assert.equal(mergeTranscriptChunks('क्या यह सही है', 'क्या यह सही है?'), 'क्या यह सही है?');
  assert.equal(mergeTranscriptChunks('what is your notice', 'notice period?'), 'what is your notice period?');
});
