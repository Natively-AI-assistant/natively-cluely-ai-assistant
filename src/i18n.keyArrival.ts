// src/i18n.keyArrival.ts
//
// "Paid? Your key is in your email." (src/components/KeyArrivalPrompt.tsx).
// English source → [ru, zh, ja, es, pt], the shape of src/i18n.keyResend.ts.
// 'Close' is left out on purpose: the app dictionary already has it.
// "Spam" and "Promotions" are Gmail's names, as each language's Gmail shows them.
//
// The rows must match what the card passes to t():
// src/lib/__tests__/KeyArrival2026_12_17.test.mjs fails on a missing or leftover row.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Paid?': ['Оплатили?', '已付款？', 'お支払い済み？', '¿Ya pagaste?', 'Já pagou?'],
  'Your key is in your email.': ['Ключ у вас в почте.', '密钥在你\u2060的\u2060邮箱里。', 'キーはメールにあります。', 'Tu clave está en tu correo.', 'Sua chave está no seu e-mail.'],
  'Find the email with this card, copy your key and paste it below.': [
    'Найдите письмо с этой карточкой, скопируйте ключ и вставьте его ниже.',
    '找到有这张卡片的邮件，把密钥粘贴到下面。',
    'このカードが載ったメールを開き、キーをコピーして下に貼り付けてください。',
    'Busca el correo con esta tarjeta, copia tu clave y pégala abajo.',
    'Procure o e-mail com este cartão, copie sua chave e cole abaixo.',
  ],
  'Not there yet? Check Spam or Promotions.': [
    'Нет письма? Загляните в «Спам».',
    '还没收到？请查看“垃圾邮件”或“推广”。',
    '届かないときは「迷惑メール」も確認。',
    '¿No está? Mira en Spam o Promociones.',
    'Não chegou? Veja em Spam ou Promoções.',
  ],
  'Paste your key': ['Вставьте ключ', '粘贴密钥', 'キーを貼り付け', 'Pega tu clave', 'Cole sua chave'],
  'Activate': ['Активировать', '激活', '有効にする', 'Activar', 'Ativar'],
  'Activating…': ['Активация…', '正在激活…', '有効にしています…', 'Activando…', 'Ativando…'],
  'Activated': ['Активировано', '已激活', '有効になりました', 'Activada', 'Ativada'],
  "I haven't paid": ['Ещё не оплачено', '我还没付款', 'まだ支払っていません', 'No he pagado', 'Ainda não paguei'],
  "That key didn't work. Check it and try again.": [
    'Этот ключ не подошёл. Проверьте его и попробуйте снова.',
    '该密钥无效。请检查后重试。',
    'このキーは使えませんでした。確認して、もう一度お試しください。',
    'Esa clave no funcionó. Revísala e inténtalo de nuevo.',
    'Essa chave não funcionou. Confira e tente novamente.',
  ],
  "You're all set.": ['Всё готово.', '一切就绪。', '準備ができました。', 'Todo listo.', 'Tudo pronto.'],
  'Your key is saved and Natively is ready.': [
    'Ключ сохранён, Natively готов к работе.',
    '密钥已保存，Natively 可以使用了。',
    'キーを保存しました。Natively を使えます。',
    'Tu clave está guardada y Natively está listo.',
    'Sua chave foi salva e o Natively está pronto.',
  ],
  'Your key is saved. Natively Pro turns on by itself in a moment.': [
    'Ключ сохранён. Natively Pro скоро включится сам.',
    '密钥已保存。Natively Pro 稍后会自动开启。',
    'キーを保存しました。Natively Pro はまもなく自動で有効になります。',
    'Tu clave está guardada. Natively Pro se activará solo en un momento.',
    'Sua chave foi salva. O Natively Pro será ativado sozinho em instantes.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const KEY_ARRIVAL_EN = Object.freeze(Object.keys(ROWS));
export const KEY_ARRIVAL_RU = column(0);
export const KEY_ARRIVAL_ZH = column(1);
export const KEY_ARRIVAL_JA = column(2);
export const KEY_ARRIVAL_ES = column(3);
export const KEY_ARRIVAL_PT = column(4);
