// src/i18n.ownKeyRefused.ts
//
// The overlay banner for one of the user's own AI keys that its provider
// refused for good (src/components/overlay/ownKeyRefusedCopy.mjs). English
// source → [ru, zh, ja, es, pt], one row per sentence, so a language can never
// miss a row the others have. Same shape as src/i18n.keyResend.ts.
//
// {{provider}} is filled in AFTER translation, so the name sits where the
// language puts it. Provider names and "Natively" are never translated.
// "AI Providers" is the Settings tab, named as each language's dictionary
// already names it (es keeps the English name); the button's own label is
// already in every dictionary.
//
// The rows must match the strings the copy module passes to t() exactly:
// src/lib/__tests__/ownKeyRefusedI18n2026_12_02.test.mjs fails on a missing
// row, a leftover row, or a dropped placeholder.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Your {{provider}} key was refused': [
    'Ваш ключ {{provider}} отклонён',
    '你的 {{provider}} 密钥被拒绝了',
    '{{provider}} のキーが拒否されました',
    'Tu clave de {{provider}} fue rechazada',
    'Sua chave de {{provider}} foi recusada',
  ],
  'Natively skips it for now. Check the key in AI Providers.': [
    'Пока Natively его не использует. Проверьте ключ в разделе «AI-провайдеры».',
    'Natively 暂时跳过它。请在“AI 提供商”中检查该密钥。',
    'Natively はこのキーを当面使いません。「AI プロバイダー」でキーを確認してください。',
    'Natively la omite por ahora. Revisa la clave en AI Providers.',
    'Por enquanto, o Natively a ignora. Verifique a chave em Provedores de IA.',
  ],
  'Your {{provider}} key is out of credit': [
    'На ключе {{provider}} закончились кредиты',
    '你的 {{provider}} 密钥额度已用完',
    '{{provider}} のキーのクレジットが不足しています',
    'Tu clave de {{provider}} se quedó sin crédito',
    'Sua chave de {{provider}} está sem crédito',
  ],
  'Natively skips it for now. Add credit with {{provider}}, or change the key in AI Providers.': [
    'Пока Natively его не использует. Пополните баланс в {{provider}} или замените ключ в разделе «AI-провайдеры».',
    'Natively 暂时跳过它。请在 {{provider}} 充值，或在“AI 提供商”中更换密钥。',
    'Natively はこのキーを当面使いません。{{provider}} でクレジットを追加するか、「AI プロバイダー」でキーを変更してください。',
    'Natively la omite por ahora. Añade crédito en {{provider}} o cambia la clave en AI Providers.',
    'Por enquanto, o Natively a ignora. Adicione crédito em {{provider}} ou altere a chave em Provedores de IA.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const OWN_KEY_REFUSED_EN = Object.freeze(Object.keys(ROWS));
export const OWN_KEY_REFUSED_RU = column(0);
export const OWN_KEY_REFUSED_ZH = column(1);
export const OWN_KEY_REFUSED_JA = column(2);
export const OWN_KEY_REFUSED_ES = column(3);
export const OWN_KEY_REFUSED_PT = column(4);
