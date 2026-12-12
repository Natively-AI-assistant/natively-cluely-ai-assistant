// src/i18n.directAssist.ts
//
// What the overlay says when a provider fails on the direct-ask path
// (src/lib/directAssistFailure.mjs, drawn by DirectAssistNotice). English
// source → [ru, zh, ja, es, pt], one row per sentence, so a language can never
// miss a row the others have. Same shape as src/i18n.onboarding.ts.
//
// Placeholders — {provider}, {seconds} — are filled AFTER translation, so the
// name sits where the language puts it (ja and zh move it; "couldn't be
// reached" moves it in ru and es too). Provider names and the provider's own
// words are never translated.
//
// "AI Providers" is the Settings tab, named as each language's dictionary
// already names it (es keeps the English name).
//
// The rows must match DIRECT_ASSIST_PHRASES + DIRECT_ASSIST_OPEN_PROVIDERS
// exactly: src/lib/__tests__/directAssistI18n2026_10_01.test.mjs fails on a
// missing row, a leftover row, or a dropped placeholder.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  // ── Why one provider failed ──
  '{provider} rejected your key or sign-in': [
    '{provider} отклонил ваш ключ или вход',
    '{provider} 拒绝了你的密钥或登录',
    '{provider} がキーまたはサインインを拒否しました',
    '{provider} rechazó tu clave o tu inicio de sesión',
    '{provider} rejeitou sua chave ou login',
  ],
  '{provider} is out of credits': [
    'У {provider} закончились кредиты',
    '{provider} 的额度已用完',
    '{provider} のクレジットが不足しています',
    '{provider} se quedó sin créditos',
    '{provider} está sem créditos',
  ],
  "{provider} doesn't have this model": [
    'У {provider} нет этой модели',
    '{provider} 没有这个模型',
    '{provider} ではこのモデルを利用できません',
    '{provider} no tiene este modelo',
    '{provider} não tem este modelo',
  ],
  "{provider} isn't set up": [
    '{provider} не настроен',
    '{provider} 尚未设置',
    '{provider} が設定されていません',
    '{provider} no está configurado',
    '{provider} não está configurado',
  ],
  '{provider} is rate limiting requests': [
    '{provider} ограничивает частоту запросов',
    '{provider} 正在限制请求频率',
    '{provider} がリクエストを制限しています',
    '{provider} está limitando las solicitudes',
    '{provider} está limitando as solicitações',
  ],
  '{provider} stopped responding': [
    '{provider} перестал отвечать',
    '{provider} 停止了响应',
    '{provider} が応答しなくなりました',
    '{provider} dejó de responder',
    '{provider} parou de responder',
  ],
  "{provider} didn't respond in time": [
    '{provider} не ответил вовремя',
    '{provider} 未及时响应',
    '{provider} が時間内に応答しませんでした',
    '{provider} no respondió a tiempo',
    '{provider} não respondeu a tempo',
  ],
  "{provider} didn't respond in {seconds} s": [
    '{provider} не ответил за {seconds} с',
    '{provider} 在 {seconds} 秒内未响应',
    '{provider} が {seconds} 秒以内に応答しませんでした',
    '{provider} no respondió en {seconds} s',
    '{provider} não respondeu em {seconds} s',
  ],
  '{provider} returned an empty answer': [
    '{provider} вернул пустой ответ',
    '{provider} 返回了空回答',
    '{provider} から空の回答が返されました',
    '{provider} devolvió una respuesta vacía',
    '{provider} retornou uma resposta vazia',
  ],
  '{provider} stopped before finishing': [
    '{provider} остановился, не закончив',
    '{provider} 未完成就停止了',
    '{provider} が途中で停止しました',
    '{provider} se detuvo antes de terminar',
    '{provider} parou antes de terminar',
  ],
  "{provider} couldn't be reached": [
    'Не удалось связаться с {provider}',
    '无法连接到 {provider}',
    '{provider} に接続できませんでした',
    'No se pudo conectar con {provider}',
    'Não foi possível acessar {provider}',
  ],
  '{provider} rejected the request as too large': [
    '{provider} отклонил запрос: он слишком большой',
    '{provider} 因请求过大而拒绝',
    '{provider} がリクエストを大きすぎるとして拒否しました',
    '{provider} rechazó la solicitud por ser demasiado grande',
    '{provider} rejeitou a solicitação por ser grande demais',
  ],
  '{provider} rejected the request': [
    '{provider} отклонил запрос',
    '{provider} 拒绝了请求',
    '{provider} がリクエストを拒否しました',
    '{provider} rechazó la solicitud',
    '{provider} rejeitou a solicitação',
  ],
  '{provider} is overloaded': [
    '{provider} перегружен',
    '{provider} 负载过高',
    '{provider} が混雑しています',
    '{provider} está sobrecargado',
    '{provider} está sobrecarregado',
  ],
  '{provider} had a server error': [
    'У {provider} произошла ошибка сервера',
    '{provider} 服务器出错',
    '{provider} でサーバーエラーが発生しました',
    '{provider} tuvo un error de servidor',
    '{provider} teve um erro no servidor',
  ],
  '{provider} failed': [
    'У {provider} произошёл сбой',
    '{provider} 出错了',
    '{provider} でエラーが発生しました',
    '{provider} falló',
    '{provider} falhou',
  ],

  // ── What happened to the answer ──
  'Answered by {provider}': [
    'Ответил {provider}',
    '由 {provider} 回答',
    '{provider} が回答しました',
    'Respondió {provider}',
    'Respondido por {provider}',
  ],
  'Trying {provider}…': [
    'Пробуем {provider}…',
    '正在尝试 {provider}…',
    '{provider} を試しています…',
    'Probando {provider}…',
    'Tentando {provider}…',
  ],
  'None of your providers could answer': [
    'Ни один из ваших провайдеров не смог ответить',
    '你的提供商都未能回答',
    'どのプロバイダーも回答できませんでした',
    'Ninguno de tus proveedores pudo responder',
    'Nenhum dos seus provedores conseguiu responder',
  ],
  'Answer cut off': [
    'Ответ оборвался',
    '回答中断',
    '回答が途中で切れました',
    'Respuesta interrumpida',
    'Resposta cortada',
  ],
  'It reached the length limit': [
    'Достигнут предел длины',
    '已达到长度上限',
    '長さの上限に達しました',
    'Llegó al límite de longitud',
    'Atingiu o limite de tamanho',
  ],
  'It started repeating itself': [
    'Ответ начал повторяться',
    '回答开始重复',
    '回答が同じ内容を繰り返し始めました',
    'Empezó a repetirse',
    'Começou a se repetir',
  ],
  'The rest of it stopped arriving': [
    'Продолжение ответа перестало приходить',
    '后续内容没有再传来',
    '続きが届かなくなりました',
    'El resto dejó de llegar',
    'O restante parou de chegar',
  ],
  'Natively lost track of this answer. Ask again.': [
    'Natively потерял этот ответ. Спросите ещё раз.',
    'Natively 丢失了这次回答。请再问一次。',
    'Natively がこの回答を見失いました。もう一度質問してください。',
    'Natively perdió esta respuesta. Vuelve a preguntar.',
    'O Natively perdeu o controle desta resposta. Pergunte novamente.',
  ],
  'No AI provider is set up yet': [
    'Ни один AI-провайдер ещё не настроен',
    '尚未设置任何 AI 提供商',
    'AI プロバイダーがまだ設定されていません',
    'Aún no hay ningún proveedor de IA configurado',
    'Nenhum provedor de IA configurado ainda',
  ],
  "The request couldn't be completed.": [
    'Не удалось выполнить запрос.',
    '请求未能完成。',
    'リクエストを完了できませんでした。',
    'No se pudo completar la solicitud.',
    'Não foi possível concluir a solicitação.',
  ],

  // ── The overlay's other answer paths (src/lib/chatFailure.mjs) ──
  'Your free trial has ended': [
    'Ваш бесплатный пробный период закончился',
    '你的免费试用已结束',
    '無料トライアルは終了しました',
    'Tu prueba gratuita ha terminado',
    'Seu período de teste grátis terminou',
  ],
  "You've reached your Natively plan's limit": [
    'Вы достигли лимита вашего тарифа Natively',
    '你已达到 Natively 套餐的上限',
    'Natively プランの上限に達しました',
    'Has alcanzado el límite de tu plan de Natively',
    'Você atingiu o limite do seu plano do Natively',
  ],
  'Your Natively plan has expired': [
    'Срок действия вашего тарифа Natively истёк',
    '你的 Natively 套餐已到期',
    'Natively プランの有効期限が切れました',
    'Tu plan de Natively ha caducado',
    'Seu plano do Natively expirou',
  ],
  // A quick action pressed again while the first press is still being answered.
  'Still finishing the previous answer…': [
    'Предыдущий ответ ещё не закончен…',
    '上一个回答还在生成中…',
    '前の回答をまだ作成中です…',
    'Aún estoy terminando la respuesta anterior…',
    'Ainda finalizando a resposta anterior…',
  ],
  'Still writing the code hint…': [
    'Подсказка по коду ещё пишется…',
    '代码提示还在生成中…',
    'コードのヒントをまだ作成中です…',
    'Aún estoy escribiendo la pista de código…',
    'Ainda escrevendo a dica de código…',
  ],

  // ── Quiet notes about an answer ──
  'Late answer to “{question}”': [
    'Запоздалый ответ на «{question}»',
    '对“{question}”的迟到回答',
    '「{question}」への遅れた回答',
    'Respuesta tardía a «{question}»',
    'Resposta tardia a “{question}”',
  ],
  'Stopped before it finished': [
    'Остановлено до завершения',
    '未完成即已停止',
    '完了前に停止しました',
    'Se detuvo antes de terminar',
    'Interrompida antes de terminar',
  ],
  'Replaced by your next question': [
    'Заменено вашим следующим вопросом',
    '已被你的下一个问题取代',
    '次の質問に置き換えられました',
    'Reemplazada por tu siguiente pregunta',
    'Substituída pela sua próxima pergunta',
  ],
  'No answer yet. Wait a few seconds after speech, then try again.': [
    'Ответа пока нет. Подождите несколько секунд после речи и попробуйте снова.',
    '还没有回答。请在对方说完后等几秒再试。',
    'まだ回答がありません。発話の数秒後にもう一度お試しください。',
    'Aún no hay respuesta. Espera unos segundos después de que hablen y vuelve a intentarlo.',
    'Ainda sem resposta. Aguarde alguns segundos após a fala e tente novamente.',
  ],

  // ── The one action ──
  'Open AI Providers': [
    'Открыть «AI-провайдеры»',
    '打开“AI 提供商”',
    '「AI プロバイダー」を開く',
    'Abrir «AI Providers»',
    'Abrir Provedores de IA',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const DIRECT_ASSIST_RU = column(0);
export const DIRECT_ASSIST_ZH = column(1);
export const DIRECT_ASSIST_JA = column(2);
export const DIRECT_ASSIST_ES = column(3);
export const DIRECT_ASSIST_PT = column(4);
