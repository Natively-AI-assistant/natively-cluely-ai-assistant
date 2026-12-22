// src/i18n.activeWindowScreenshot.ts
//
// Active Window Screenshot (#849): the Settings › Keybinds row, the Help row,
// and the "Not set" chip a key with no binding shows (KeyRecorder). The
// overlay banner's title stays English like main's own capture-banner titles:
// its error tone is read from the English text. English source → [ru, zh, ja, es, pt], one
// row per string. Same shape as src/i18n.screenshotScreen.ts.
//
// The rows must match the strings passed to t() exactly:
// electron/services/__tests__/ActiveWindowScreenshot2026_12_19.test.mjs fails on a
// missing row or a leftover row.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Active Window Screenshot': [
    'Снимок активного окна',
    '活动窗口截图',
    'アクティブウィンドウのスクリーンショット',
    'Captura de la ventana activa',
    'Captura da janela ativa',
  ],
  'Active window screenshot': [
    'Снимок активного окна',
    '活动窗口截图',
    'アクティブウィンドウのスクリーンショット',
    'Captura de la ventana activa',
    'Captura da janela ativa',
  ],
  'Attaches only the window you are working in. Set its key in Keybinds.': [
    'Прикрепляет только окно, в котором вы работаете. Клавишу задайте в разделе «Горячие клавиши».',
    '只附加你正在使用的窗口。在“快捷键”中设置它的按键。',
    '作業中のウィンドウだけを添付します。キーは「キーバインド」で設定します。',
    'Adjunta solo la ventana en la que estás trabajando. Elige su tecla en Atajos de teclado.',
    'Anexa só a janela em que você está trabalhando. Defina a tecla em Atalhos.',
  ],
  'Not set': [
    'Не задано',
    '未设置',
    '未設定',
    'Sin asignar',
    'Não definido',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const ACTIVE_WINDOW_SCREENSHOT_EN = Object.freeze(Object.keys(ROWS));
export const ACTIVE_WINDOW_SCREENSHOT_RU = column(0);
export const ACTIVE_WINDOW_SCREENSHOT_ZH = column(1);
export const ACTIVE_WINDOW_SCREENSHOT_JA = column(2);
export const ACTIVE_WINDOW_SCREENSHOT_ES = column(3);
export const ACTIVE_WINDOW_SCREENSHOT_PT = column(4);
