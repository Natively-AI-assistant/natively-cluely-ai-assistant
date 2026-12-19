// src/i18n.answerStartInView.ts
//
// Settings › Overlay › Keep the answer's start in view (AnswerStartInViewRow
// in src/components/settings/OverlaySettings.tsx, issue #854). English source
// → [ru, zh, ja, es, pt], one row per string. Same shape as
// src/i18n.screenshotScreen.ts. "The down arrow" is the overlay's Jump to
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
  'When you ask for an answer, the overlay stops scrolling once its first line reaches the top, so you read it from the start. Scroll down or press the down arrow to follow the newest text.': [
    'Когда вы просите ответ, оверлей перестаёт прокручиваться, как только его первая строка доходит до верха, и вы читаете его с начала. Прокрутите вниз или нажмите стрелку вниз, чтобы следить за новым текстом.',
    '当你请求回答时，回答的第一行到达顶部后浮窗就停止滚动，让你从头阅读。向下滚动或点击向下箭头可跟随最新文字。',
    '回答を求めたとき、最初の行が上端に届いた時点でオーバーレイのスクロールが止まり、冒頭から読めます。最新のテキストを追うには、下にスクロールするか下向きの矢印を押します。',
    'Cuando pides una respuesta, el overlay deja de desplazarse en cuanto su primera línea llega arriba, para que la leas desde el principio. Desplázate hacia abajo o pulsa la flecha hacia abajo para seguir el texto más reciente.',
    'Quando você pede uma resposta, o overlay para de rolar assim que a primeira linha chega ao topo, para você ler desde o começo. Role para baixo ou toque na seta para baixo para acompanhar o texto mais recente.',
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
