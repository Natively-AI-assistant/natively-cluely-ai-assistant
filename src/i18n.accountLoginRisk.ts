// src/i18n.accountLoginRisk.ts
//
// The warning under the last account login in Settings, AI Providers (Google
// Antigravity and OpenAI Codex): signing in with those accounts is the user's
// own risk. English source → [ru, zh, ja, es, pt], same shape as
// src/i18n.ownKeyRefused.ts.
//
// src/components/__tests__/AccountLoginRisk2026_12_30.test.mjs fails if the
// panel's sentence and this table drift apart.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Using Antigravity or Codex is at your own risk. Natively is not responsible if your account is restricted or banned. We recommend using only the Natively API.': [
    'Вы используете Antigravity или Codex на свой страх и риск. Natively не несёт ответственности, если ваш аккаунт ограничат или заблокируют. Рекомендуем использовать только Natively API.',
    '使用 Antigravity 或 Codex 的风险由你自行承担。如果你的账号被限制或封禁，Natively 概不负责。我们建议只使用 Natively API。',
    'Antigravity や Codex の利用は自己責任でお願いします。アカウントが制限または停止されても、Natively は責任を負いません。Natively API のみのご利用をおすすめします。',
    'El uso de Antigravity o Codex es bajo tu propio riesgo. Natively no se hace responsable si tu cuenta es restringida o bloqueada. Recomendamos usar solo Natively API.',
    'O uso do Antigravity ou do Codex é por sua conta e risco. O Natively não se responsabiliza se a sua conta for restrita ou banida. Recomendamos usar apenas a API do Natively.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const ACCOUNT_LOGIN_RISK_EN = Object.freeze(Object.keys(ROWS));
export const ACCOUNT_LOGIN_RISK_RU = column(0);
export const ACCOUNT_LOGIN_RISK_ZH = column(1);
export const ACCOUNT_LOGIN_RISK_JA = column(2);
export const ACCOUNT_LOGIN_RISK_ES = column(3);
export const ACCOUNT_LOGIN_RISK_PT = column(4);
