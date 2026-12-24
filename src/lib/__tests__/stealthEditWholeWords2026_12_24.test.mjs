// 2026-12-24: in a box that is typed into through the keyboard hook, Backspace on an emoji
// left half of it, a broken character that was also sent with the question. And word-delete
// cleared the whole line in Chinese, Japanese and Thai, which have no spaces between words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backspace, deleteWord } from '../stealthEdit.mjs';

const after = (edit, value) => edit({ value, allSelected: false }).value;

test('Backspace takes an emoji whole', () => {
  for (const emoji of ['😀', '👍🏽', '👨‍👩‍👧', '🇩🇪', '❤️', '1️⃣', '𠮷']) assert.equal(after(backspace, `ok ${emoji}`), 'ok ', emoji);
});

test('and one letter, or the sign on a letter, of anything else', () => {
  for (const [value, left] of [['ok', 'o'], ['ok 5', 'ok '], ['कि', 'क'], ['日期', '日'], ['e\u0301', 'e'], ['', '']]) assert.equal(after(backspace, value), left);
});

test('word-delete takes the last word where words have no spaces between them', () => {
  for (const [value, left] of [
    ['我想知道这个项目的截止日期', '我想知道这个项目的截止'],
    ['我想知道截止日期。 ', '我想知道截止'],
    ['締め切りはいつ', '締め切りは'],
    ['ฉันอยากรู้กำหนดส่ง', 'ฉันอยากรู้กำหนด'],
    ['Explain 这个项目', 'Explain 这个'],
    ['Explain 这个', 'Explain'],
  ]) assert.equal(after(deleteWord, value), left);
});

test('repeated, it empties such a line word by word', () => {
  let value = '我想知道这个项目的截止日期';
  let presses = 0;
  for (; value; presses += 1) value = after(deleteWord, value);
  assert.ok(presses > 3 && presses < 13, `${presses} presses`);
});
