// The text of a file that is not UTF-8.
//
// Excel's plain "CSV", Notepad on older Windows and many exports write in the
// code page of the computer they ran on. Read as UTF-8, each of their letters
// outside ASCII became U+FFFD: a German or Russian price list was stored, searched
// and quoted as "M\uFFFDller" (2026-12-24).
//
// Such a file does not say what it is in. The computer's own languages are the
// best hint; among the code pages worth trying, the one wins that leaves the
// fewest characters where no text has them.

import { isUtf8 } from 'node:buffer';

/** The code page Windows gives a language; all others have windows-1252. */
const CODE_PAGE_OF: Array<[RegExp, string]> = [
  [/^zh\b.*\b(hant|tw|hk|mo)\b/i, 'big5'], [/^zh\b/i, 'gb18030'], [/^ja\b/i, 'shift_jis'], [/^ko\b/i, 'euc-kr'],
  [/^sr-latn\b/i, 'windows-1250'], [/^(ru|uk|be|bg|mk|sr|kk|ky|mn|tg|tt)\b/i, 'windows-1251'],
  [/^(pl|cs|sk|hu|sl|hr|bs|ro|sq)\b/i, 'windows-1250'], [/^el\b/i, 'windows-1253'], [/^(tr|az)\b/i, 'windows-1254'],
  [/^(he|iw|yi)\b/i, 'windows-1255'], [/^(ar|fa|ur)\b/i, 'windows-1256'], [/^(et|lv|lt)\b/i, 'windows-1257'],
  [/^vi\b/i, 'windows-1258'], [/^th\b/i, 'windows-874'],
];

/** For a file from somewhere else. gb18030 comes last: it reads nearly any bytes as Chinese. */
const ELSEWHERE = ['macintosh', 'windows-1250', 'windows-1251', 'shift_jis', 'euc-kr', 'big5', 'gb18030'];

const LATIN = 'A-Za-z\\u00c0-\\u024f';
const OTHER_ALPHABETS = '\\p{Script=Cyrillic}\\p{Script=Greek}\\p{Script=Hebrew}\\p{Script_Extensions=Arabic}\\p{Script=Thai}';
const CJK = '\\p{Script=Han}\\p{Script=Hangul}\\p{Script=Hiragana}\\p{Script=Katakana}';
const HALF_WIDTH_KANA = '[\\uff61-\\uff9f]'; // what a Japanese bank writes: "ﾌﾘｺﾐ ﾔﾏﾀﾞ ﾀﾛｳ"

/** What the wrong code page makes of a text. */
const OUT_OF_PLACE = [
  '[\\ufffd\\u0080-\\u009f\\p{Co}\\p{Cn}]',                                     // no character
  `(?<=[A-Za-z\\p{Script=Han}])${HALF_WIDTH_KANA}|${HALF_WIDTH_KANA}(?=[A-Za-z\\p{Script=Han}])`,  // "Grﾟe"
  '(?<=[\\p{Script=Han}\\d])\\p{Script=Bopomofo}|\\p{Script=Bopomofo}(?=[\\p{Script=Han}\\d])',  // "奀潔ㄩ2026"
  '(?<=\\p{Ll})(?![A-Z])\\p{Lu}|(?<=\\p{Lu})(?![A-Z])\\p{Lu}(?=\\p{Ll})',      // a capital inside a word: "fŸr", "MŸller"
  // a sign inside a word: "M¸ller". Chinese and Japanese have no space around theirs: "田中、佐藤"
  `(?<=(?![${CJK}])\\p{L})[^\\x00-\\x7f\\p{L}\\p{M}\\p{Nd}\\s‘’–—…·・]+(?=(?![${CJK}])\\p{L})`,
  '(?<=\\p{L})[§¶¿¡¸¨¬¤¦¯‡†‰ˆ˜](?!\\p{L})|[£¥¢](?=(?![A-Za-z])\\p{L})',         // or on its wrong side: "Wei§", "£ódź", but not "£m", "£k"
  '(?<!\\p{L})(?![A-Z])\\p{Lu}(?=\\d)',                                         // "Ł5" for "£5"
  '[\\u00c0-\\u024f]{3,}',                                                      // "Êëèåíò"
  `(?<=[${LATIN}])[${OTHER_ALPHABETS}]|(?<=[${OTHER_ALPHABETS}])[${LATIN}]`,    // two alphabets in one word: "Mьller"
  `(?<=[A-Za-z])[${CJK}](?![${CJK}])|(?<![${CJK}])[${CJK}](?=[A-Za-z])`,        // one CJK character in a Latin word
  '(?<=\\p{Script=Hangul})\\p{Script=Han}|(?<=\\p{Script=Han})\\p{Script=Hangul}',
].map((pattern) => new RegExp(pattern, 'gu'));

function outOfPlace(text: string): number {
  let count = 0;
  for (const pattern of OUT_OF_PLACE) for (const match of text.match(pattern) ?? []) count += match.length;
  return count;
}

const SAMPLE_BYTES = 64 * 1024;

/** Enough of the file to tell: whole lines, from the first one with a byte outside ASCII. */
function sampleOf(bytes: Buffer): Buffer {
  let first = 0;
  while (first < bytes.length && bytes[first] < 0x80) first++;
  const start = bytes.lastIndexOf(0x0a, first) + 1;
  if (bytes.length - start <= SAMPLE_BYTES) return bytes.subarray(start);
  const end = bytes.lastIndexOf(0x0a, start + SAMPLE_BYTES);
  return bytes.subarray(start, end > first ? end : first + SAMPLE_BYTES);
}

/** `languages`: what the computer is set to ("de-DE", "ru"). */
export function decodeText(bytes: Buffer, languages: string[]): string {
  if (isUtf8(bytes)) return bytes.toString('utf8');

  const sample = sampleOf(bytes);
  // "stream": a character cut off by the end of the sample is no fault.
  const read = (encoding: string): string => new TextDecoder(encoding).decode(sample, { stream: true });

  // UTF-8 with a few broken bytes is still UTF-8.
  const asUtf8 = read('utf-8').match(/[^\x00-\x7f]/gu) ?? [];
  const broken = asUtf8.filter((c) => c === '\ufffd').length;
  if (broken * 2 <= asUtf8.length) return bytes.toString('utf8');

  let best = 'windows-1252', fewest = Infinity;
  const tryAll = (encodings: Iterable<string>): void => {
    for (const encoding of encodings) {
      const count = outOfPlace(read(encoding));
      if (count < fewest) { best = encoding; fewest = count; }
    }
  };
  // windows-1252 last: it reads Czech or Turkish without a fault too, only wrong.
  const own = languages.map((l) => CODE_PAGE_OF.find(([of]) => of.test(l))?.[1]).filter((e) => e !== undefined);
  tryAll(new Set([...own, 'windows-1252']));
  let outside = 0;
  for (const byte of sample) if (byte >= 0x80) outside++;
  if (fewest > outside / 10) tryAll(ELSEWHERE);

  return new TextDecoder(best).decode(bytes);
}
