// i18n.tinyAsr.ts
//
// Settings › Audio: the strings the TinyASR language packs added (2026-12-30),
// their family line in the Model Library and the hint under Language for a
// language that only some local models have.
// Order in each row: Russian, Chinese, Japanese, Spanish, Portuguese.

const ROWS: Record<string, readonly [string, string, string, string, string]> = {
  "Telegram's small models, one per group of languages": [
    'Небольшие модели Telegram, по одной на группу языков',
    'Telegram 的小型模型，每组语言一个',
    'Telegram の小型モデル。言語グループごとに1つ',
    'Modelos pequeños de Telegram, uno por grupo de idiomas',
    'Modelos pequenos do Telegram, um por grupo de idiomas',
  ],
  'is only available with some local models — pick one of the listed languages.': [
    'доступен только с некоторыми локальными моделями — выберите один из языков в списке.',
    '仅部分本地模型支持 — 请选择列表中的语言。',
    'は一部のローカルモデルでのみ利用できます — 一覧の言語から選んでください。',
    'solo está disponible con algunos modelos locales — elige uno de los idiomas de la lista.',
    'só está disponível com alguns modelos locais — escolha um dos idiomas listados.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const TINY_ASR_EN = Object.freeze(Object.keys(ROWS));
export const TINY_ASR_RU = column(0);
export const TINY_ASR_ZH = column(1);
export const TINY_ASR_JA = column(2);
export const TINY_ASR_ES = column(3);
export const TINY_ASR_PT = column(4);
