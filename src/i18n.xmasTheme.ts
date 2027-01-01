// src/i18n.xmasTheme.ts
//
// The Christmas theme's row in Settings › General (src/components/SettingsOverlay.tsx).
// English source → [ru, zh, ja, es, pt], one row per string. Same shape as
// src/i18n.foundUs.ts.
//
// src/lib/__tests__/xmasThemeI18n2026_12_23.test.mjs fails on a missing row or a
// leftover one.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Christmas theme': ['Рождественская тема', '圣诞主题', 'クリスマステーマ', 'Tema navideño', 'Tema de Natal'],
  'Snow, a tree and bells on the home screen until 6 January': [
    'Снег, ёлка и колокольчики на главном экране до 6 января',
    '主屏幕上的雪花、圣诞树和铃铛，持续到 1 月 6 日',
    'ホーム画面に雪とツリーとベルを表示します（1月6日まで）',
    'Nieve, un árbol y campanas en la pantalla de inicio hasta el 6 de enero',
    'Neve, uma árvore e sinos na tela inicial até 6 de janeiro',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const XMAS_THEME_EN = Object.freeze(Object.keys(ROWS));
export const XMAS_THEME_RU = column(0);
export const XMAS_THEME_ZH = column(1);
export const XMAS_THEME_JA = column(2);
export const XMAS_THEME_ES = column(3);
export const XMAS_THEME_PT = column(4);
