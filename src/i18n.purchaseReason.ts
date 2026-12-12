// src/i18n.purchaseReason.ts
//
// The "What's stopping you?" card in the launcher
// (src/components/onboarding/PurchaseReasonToaster.tsx). English source →
// [ru, zh, ja, es, pt], one row per string, so a language can never miss a row
// the others have. Same shape as src/i18n.keyResend.ts.
//
// 'Not now' and 'Close' are left out on purpose: the app dictionary already
// translates them, and that wording stands.
//
// The rows must match the strings the card passes to t() and its answer
// labels (src/lib/cards/purchaseReason.mjs) exactly:
// src/lib/__tests__/purchaseReasonI18n2026_12_04.test.mjs fails on a missing
// row or a leftover one.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Quick question': ['Короткий вопрос', '简单问一下', 'ひとつ質問です', 'Una pregunta rápida', 'Pergunta rápida'],
  "What's stopping you?": ['Что вас останавливает?', '是什么让你犹豫？', '何が気になっていますか？', '¿Qué te frena?', 'O que está impedindo você?'],
  'You opened a checkout and did not finish it. One tap tells us what got in the way.': [
    'Вы открыли страницу оплаты, но не завершили покупку. Одно нажатие подскажет нам, что помешало.',
    '你打开了结账页面，但没有完成购买。点一下，告诉我们是什么阻碍了你。',
    'チェックアウトを開きましたが、購入は完了していません。ワンタップで、何が妨げになったか教えてください。',
    'Abriste el pago y no lo terminaste. Con un toque nos cuentas qué te detuvo.',
    'Você abriu um checkout e não o concluiu. Um toque nos diz o que atrapalhou.',
  ],
  'Too expensive': ['Слишком дорого', '太贵了', '高すぎる', 'Demasiado caro', 'Muito caro'],
  'Not sure it works for me': ['Не уверен, что мне подойдёт', '不确定是否适合我', '自分に合うかわからない', 'No sé si me sirve', 'Não tenho certeza se funciona para mim'],
  'Still trying it': ['Ещё пробую', '还在试用', 'まだ試している', 'Todavía lo estoy probando', 'Ainda estou testando'],
  'Using my own keys': ['Пользуюсь своими ключами', '在用自己的密钥', '自分のキーを使っている', 'Uso mis propias claves', 'Estou usando minhas próprias chaves'],
  'Payment did not go through': ['Оплата не прошла', '付款没有成功', '支払いが完了しなかった', 'El pago no se completó', 'O pagamento não foi concluído'],
  'Wrong plan for me': ['Не тот тариф', '方案不适合我', '合うプランがない', 'No es el plan para mí', 'Plano errado para mim'],
  'I already bought': ['Я уже купил', '我已经买了', 'もう購入した', 'Ya lo compré', 'Eu já comprei'],
  'Something else': ['Другое', '其他原因', 'その他', 'Otra cosa', 'Outro motivo'],
  "Don't ask again": ['Больше не спрашивать', '不再询问', '今後は表示しない', 'No volver a preguntar', 'Não perguntar novamente'],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const PURCHASE_REASON_EN = Object.freeze(Object.keys(ROWS));
export const PURCHASE_REASON_RU = column(0);
export const PURCHASE_REASON_ZH = column(1);
export const PURCHASE_REASON_JA = column(2);
export const PURCHASE_REASON_ES = column(3);
export const PURCHASE_REASON_PT = column(4);
