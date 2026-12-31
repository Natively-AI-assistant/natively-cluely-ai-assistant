/**
 * Did the user ASK something of their own, or are they answering? A press after "Sure, so when I was at Acme…"
 * or "TCP is connection oriented and it is reliable, which means" is for the other party's question: the words
 * "when" and "which" alone took its place, and the half-started answer was answered (2026-12-25).
 *
 * A question mark says so. Speech services that write none are read by the start of a sentence, or of a part of
 * one after a comma ("let me check the scorecard, what are we actually scoring on").
 */
const LEAD_INS = String.raw`(?:(?:so|okay|ok|and|but|also|well|right|sure|yeah|yes|oh|hey|um+|uh+|actually|sorry|thanks|great|cool|wait|alright|hmm|guys|everyone)[,\s]+)*`;
const SOMEONE = String.raw`(?:anyone|anybody|someone|somebody|we|they|he|she|it|you|i|that|this|these|those|there|the\s+\w+|our\s+\w+|your\s+\w+|their\s+\w+|my\s+\w+)`;
const AUX = String.raw`(?:is|are|was|were|do|does|did|will|can|could|should|would|has|have|had)`;
const ASKS = [
  String.raw`(?:what|which|who|whom|when|where|why|how)(?:'s\b|(?:\s+exactly)?\s+${AUX}\b)`,
  // "what happens if we cancel", "what about the length", "which plan includes SSO", "what time works for you" (2026-12-26);
  // not "what happens is that", "which reduces costs".
  String.raw`what\s+happens\s+(?:if|when|after|next|then|to|with|once|at|on|in)\b`,
  String.raw`what\s+(?:about|if|(?:percentage|share|part|proportion|number|amount)\s+of)\b`,
  String.raw`(?:what|which)\s+(?:kind|sort|type)s?\s+of\b`,
  String.raw`(?:what|which)\s+(?![a-z]*s\b)[\w-]+\s+(?:includes|works|covers|comes|gives|has|needs|owns|handles|supports|applies|fits|runs|uses|offers|requires|goes|starts|ends|counts|matters)\b`,
  String.raw`(?:tell|show|give)\s+(?:me|us)\b`,
  String.raw`i(?:'d|\s+would)\s+(?:like|love)\s+to\s+(?:know|ask|understand|hear)\b`,
  String.raw`how\s+(?:many|much|long|often|big|far|soon)\b`,
  // "what window did they mention", "which vendor was it"; not "what matters to me is", an answer.
  String.raw`(?:what|which)\s+(?!(?:i|we|they|he|she|it|you|means|matters|happens|happened|helps|helped|works|worked|makes|made|drives|really|also|then)\b)[\w-]+(?:\s+[\w-]+)?\s+(?:${AUX})\b`,
  String.raw`who\s+(?!knows\b|i\b)\w+`,
  String.raw`remind\s+(?:me|us)\b`,
  String.raw`${AUX}\s+${SOMEONE}\b`,
].join('|');
const AT_A_START = new RegExp(String.raw`(?:^|[.!;…]\s+)${LEAD_INS}(?:${ASKS})`, 'i');
const AFTER_A_COMMA = new RegExp(String.raw`,\s+${LEAD_INS}(?:what|who|when|where|why|how)(?:\s+(?:many|much|long|often)\b|\s+${AUX}\s+${SOMEONE}\b)`, 'i');
/** "…, you know?", "right?": the user checks that they are followed. */
const TAG_QUESTION = /[\s,.]+(?:you know(?: what i mean)?|you see|right|okay|ok|yeah|huh|does that make sense)\s*[?？]/gi;

export function asksSomething(spoken: string): boolean {
  const text = String(spoken ?? '').replace(/[’‘]/g, "'").replace(TAG_QUESTION, '.').trim();
  return /[?？؟]/.test(text) || AT_A_START.test(text) || AFTER_A_COMMA.test(text);
}
