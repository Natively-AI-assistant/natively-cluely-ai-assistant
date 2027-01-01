// src/i18n.overlayTextSize.ts
//
// Settings › Overlay › Text size (OverlayTextSizeRow in
// src/components/settings/OverlaySettings.tsx, issue #673). English source
// → [ru, zh, ja, es, pt], one row per string. Same shape as
// src/i18n.answerStartInView.ts. {n} is the picked size.
//
// The rows must match the strings the row passes to t() exactly:
// src/components/__tests__/OverlayTextSize2026_12_24.test.mjs fails on a
// missing row or a leftover row.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Text size': [
    'Размер текста',
    '文字大小',
    '文字サイズ',
    'Tamaño del texto',
    'Tamanho do texto',
  ],
  'Answers, transcript and typing at {n} px': [
    'Ответы, расшифровка и ввод: {n} px',
    '回答、转录和输入文字为 {n} px',
    '回答、文字起こし、入力の文字は {n} px',
    'Respuestas, transcripción y escritura a {n} px',
    'Respostas, transcrição e digitação em {n} px',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const OVERLAY_TEXT_SIZE_EN = Object.freeze(Object.keys(ROWS));
export const OVERLAY_TEXT_SIZE_RU = column(0);
export const OVERLAY_TEXT_SIZE_ZH = column(1);
export const OVERLAY_TEXT_SIZE_JA = column(2);
export const OVERLAY_TEXT_SIZE_ES = column(3);
export const OVERLAY_TEXT_SIZE_PT = column(4);
