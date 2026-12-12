// src/i18n.foundUs.ts
//
// The "Where did you find us?" card in the launcher
// (src/components/onboarding/FoundUsToaster.tsx). English source →
// [ru, zh, ja, es, pt], one row per string. Same shape as src/i18n.purchaseReason.ts.
//
// Left out on purpose: 'Quick question', "Don't ask again", 'Not now' and
// 'Close' (already translated for the cards before this one), and the product
// names (Google, ChatGPT, Reddit…), which stay as they are in every language.
//
// src/lib/__tests__/foundUsI18n2026_12_06.test.mjs fails on a missing row or a
// leftover one.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Where did you find us?': ['Где вы о нас узнали?', '你是在哪里发现我们的？', 'どこで知りましたか？', '¿Dónde nos encontraste?', 'Onde você nos encontrou?'],
  'One tap tells us where to keep showing up for people like you.': [
    'Одно нажатие подскажет, где нам стоит появляться для таких, как вы.',
    '点一下，告诉我们该在哪里继续出现，让更多像你一样的人看到。',
    'ワンタップで教えてください。あなたのような人に届く場所で、これからも発信していきます。',
    'Con un toque nos dices dónde seguir apareciendo para gente como tú.',
    'Um toque nos diz onde continuar aparecendo para pessoas como você.',
  ],
  'A friend': ['Друг', '朋友推荐', '友人から', 'Un amigo', 'Um amigo'],
  'Elsewhere': ['Где-то ещё', '其他地方', 'その他', 'En otro lado', 'Outro lugar'],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const FOUND_US_EN = Object.freeze(Object.keys(ROWS));
export const FOUND_US_RU = column(0);
export const FOUND_US_ZH = column(1);
export const FOUND_US_JA = column(2);
export const FOUND_US_ES = column(3);
export const FOUND_US_PT = column(4);
