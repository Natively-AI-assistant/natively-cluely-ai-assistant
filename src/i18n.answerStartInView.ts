// src/i18n.answerStartInView.ts
//
// Settings › Overlay › Keep the answer's start in view (AnswerStartInViewRow
// in src/components/settings/OverlaySettings.tsx, issue #854). English source
// → [ru, zh, ja, es, pt], one row per string. Same shape as
// src/i18n.screenshotScreen.ts. "The arrow" is the overlay's Jump to
// latest pill, which shows only an arrow.
//
// The rows must match the strings the row passes to t() exactly:
// src/components/__tests__/AnswerStartInView2026_12_19.test.mjs fails on a
// missing row or a leftover row.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  "Keep the answer's start in view": [
    'Начало ответа на экране',
    '保持回答开头可见',
    '回答の冒頭を表示したままにする',
    'Mantener visible el inicio de la respuesta',
    'Manter o início da resposta visível',
  ],
  'Stops scrolling when an answer you asked for reaches the top. Scroll down or press the arrow to follow it.': [
    'Запрошенный ответ перестаёт прокручиваться у верха. Прокрутите вниз или нажмите стрелку, чтобы следить за ним.',
    '你请求的回答到达顶部时停止滚动。向下滚动或点击箭头可继续跟随。',
    '求めた回答が上端に届くとスクロールが止まります。下にスクロールするか矢印を押すと続きを追えます。',
    'Deja de desplazarse cuando la respuesta que pediste llega arriba. Desplázate hacia abajo o pulsa la flecha para seguirla.',
    'Para de rolar quando a resposta que você pediu chega ao topo. Role para baixo ou toque na seta para acompanhá-la.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const ANSWER_START_IN_VIEW_EN = Object.freeze(Object.keys(ROWS));
export const ANSWER_START_IN_VIEW_RU = column(0);
export const ANSWER_START_IN_VIEW_ZH = column(1);
export const ANSWER_START_IN_VIEW_JA = column(2);
export const ANSWER_START_IN_VIEW_ES = column(3);
export const ANSWER_START_IN_VIEW_PT = column(4);
