// src/i18n.localRepos.ts
//
// Settings > Retrieval > Local Git folders
// (src/components/settings/LocalRepositoriesSettings.tsx), and the line under an
// answer from them on a saved meeting's page. English source →
// [ru, zh, ja, es, pt], one row per string. Same shape as src/i18n.foundUs.ts.
//
// src/lib/__tests__/localReposI18n.test.mjs fails on a missing row or a leftover one.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'Local Git folders': ['Локальные папки Git', '本地 Git 文件夹', 'ローカル Git フォルダー', 'Carpetas Git locales', 'Pastas Git locais'],
  'In the {mode} mode, What to Answer and typed chat can read the committed files in these folders. The search runs on this computer, and with many large folders an answer waits for it a few seconds.': [
    'В режиме {mode} «Что ответить?» и чат могут читать закоммиченные файлы из этих папок. Поиск идёт на этом компьютере, и если больших папок много, ответ ждёт его несколько секунд.',
    '在 {mode} 模式下，“要回答什么？”和打字聊天可以读取这些文件夹中已提交的文件。搜索在这台电脑上进行；如果大文件夹很多，回答会为此等待几秒。',
    '{mode} モードでは、「何に答えますか？」とテキストチャットがこれらのフォルダーのコミット済みファイルを読み取れます。検索はこのパソコン上で行われ、大きなフォルダーが多いと回答は数秒待ちます。',
    'En el modo {mode}, «¿Qué responder?» y el chat escrito pueden leer los archivos confirmados de estas carpetas. La búsqueda se hace en este ordenador y, con muchas carpetas grandes, la respuesta la espera unos segundos.',
    'No modo {mode}, “O que responder?” e o chat escrito podem ler os arquivos já commitados destas pastas. A busca é feita neste computador e, com muitas pastas grandes, a resposta espera por ela alguns segundos.',
  ],
  'Try again': ['Повторить', '重试', '再試行', 'Reintentar', 'Tentar novamente'],
  'Add folders': ['Добавить папки', '添加文件夹', 'フォルダーを追加', 'Añadir carpetas', 'Adicionar pastas'],
  'Remove {name}': ['Убрать {name}', '移除 {name}', '{name} を外す', 'Quitar {name}', 'Remover {name}'],
  'Who may be sent the matching code': [
    'Кому можно отправлять найденный код', '可以把匹配的代码发送给谁', '一致したコードの送信を許可する相手', 'A quién se le puede enviar el código encontrado', 'Quem pode receber o código encontrado',
  ],
  'Every provider is off until you turn it on. One that is off never gets this code, not even as a fallback. This choice applies to every mode.': [
    'Каждый провайдер выключен, пока вы его не включите. Выключенный никогда не получит этот код, даже как запасной. Выбор действует во всех режимах.',
    '每个提供商默认关闭，由你手动开启。关闭的提供商绝不会收到这些代码，即使作为备用也不会。此选择适用于所有模式。',
    'どのプロバイダーも、オンにするまではオフです。オフのプロバイダーには、代替としてであっても、このコードが送られることはありません。この設定はすべてのモードに適用されます。',
    'Todos los proveedores están desactivados hasta que los actives. Uno desactivado nunca recibe este código, ni siquiera como alternativa. Esta elección vale para todos los modos.',
    'Todos os provedores ficam desligados até você ligar. Um provedor desligado nunca recebe este código, nem como alternativa. Esta escolha vale para todos os modos.',
  ],
  'your current model': ['ваша текущая модель', '你当前的模型', '現在のモデル', 'tu modelo actual', 'seu modelo atual'],
  'Allow {name} to be sent this code': [
    'Разрешить отправлять этот код в {name}', '允许把这些代码发送给 {name}', '{name} へのこのコードの送信を許可', 'Permitir enviar este código a {name}', 'Permitir enviar este código para {name}',
  ],
  '{name} answers with your current model and is off here, so its answers do not use these folders.': [
    'С текущей моделью отвечает {name}, а здесь этот провайдер выключен, поэтому его ответы не используют эти папки.',
    '你当前的模型由 {name} 提供，而它在这里是关闭的，所以它的回答不会使用这些文件夹。',
    '現在のモデルは {name} が応答しますが、ここではオフのため、その回答ではこれらのフォルダーを使いません。',
    '{name} responde con tu modelo actual y aquí está desactivado, así que sus respuestas no usan estas carpetas.',
    '{name} responde com o seu modelo atual e está desligado aqui, então as respostas dele não usam estas pastas.',
  ],
  'Direct Assist, chat on your phone and questions about past meetings or a screenshot do not read these folders. The Speak button does so only for a short follow-up.': [
    'Direct Assist, чат на телефоне и вопросы о прошлых встречах или о снимке экрана эти папки не читают. Кнопка «Сказать» читает их только для короткого уточняющего вопроса.',
    'Direct Assist、手机上的聊天以及关于过往会议或截图的问题不会读取这些文件夹。“说话”按钮只在简短的追问时读取它们。',
    'Direct Assist、スマートフォンでのチャット、過去の会議やスクリーンショットに関する質問では、これらのフォルダーを読み取りません。「話す」ボタンは短い追加の質問のときだけ読み取ります。',
    'Direct Assist, el chat del teléfono y las preguntas sobre reuniones pasadas o una captura de pantalla no leen estas carpetas. El botón Hablar solo las lee para una pregunta de seguimiento corta.',
    'A Assistência direta, o chat no celular e as perguntas sobre reuniões passadas ou uma captura de tela não leem estas pastas. O botão Falar só as lê em uma pergunta curta de continuação.',
  ],
  'With Reference files off for AI providers, only a model on this computer gets the code.': [
    'Пока справочные файлы выключены для AI-провайдеров, код получает только модель на этом компьютере.',
    '对 AI 提供商关闭 Reference files 时，只有这台电脑上的模型会得到代码。',
    'AI プロバイダー向けの参照ファイルがオフの間は、このパソコン上のモデルだけがコードを受け取ります。',
    'Con Reference files desactivado para los proveedores de IA, solo un modelo en este ordenador recibe el código.',
    'Com os Arquivos de referência desligados para os provedores de IA, só um modelo neste computador recebe o código.',
  ],
  'An answer that names or quotes this code, or is to a question about it ("our code", "which file"), is shown on your screen, on your phone if you mirror it there, and in the saved meeting. Notes, exports and other AI providers get only a note in its place. Other answers are kept as usual, even when they retell the code in ordinary words.': [
    'Ответ, в котором есть имена или цитаты из этого кода, и ответ на вопрос о нём («наш код», «в каком файле») видны на экране, на телефоне, если вы включили Phone Mirror, и в сохранённой встрече. В заметки, экспорт и другим AI-провайдерам вместо них попадает только пометка. Остальные ответы сохраняются как обычно, даже если пересказывают код обычными словами.',
    '提到或引用这些代码的回答，以及对有关这些代码的问题（“我们的代码”“哪个文件”）的回答，会显示在屏幕上（如果镜像到手机，也会显示在手机上），并保存在会议中。笔记、导出和其他 AI 提供商只会得到一条说明。其他回答照常保存，即使用普通的话转述了代码。',
    'このコードの名前や引用を含む回答と、コードについての質問（「私たちのコード」「どのファイル」）への回答は、画面と保存された会議（ミラーリングしている場合はスマートフォンにも）に表示されます。ノート、エクスポート、ほかの AI プロバイダーには代わりにメモだけが渡されます。それ以外の回答は、コードの内容をふつうの言葉で述べていても、通常どおり保存されます。',
    'Una respuesta que nombra o cita este código, o que contesta a una pregunta sobre él («nuestro código», «qué archivo»), se muestra en tu pantalla, en tu teléfono si la duplicas allí, y en la reunión guardada. Las notas, las exportaciones y otros proveedores de IA reciben solo una nota en su lugar. Las demás respuestas se guardan como siempre, aunque cuenten el código con palabras corrientes.',
    'Uma resposta que cita nomes ou trechos deste código, ou que responde a uma pergunta sobre ele (“nosso código”, “qual arquivo”), aparece na sua tela, no seu celular se você a espelhar nele, e na reunião salva. As notas, as exportações e outros provedores de IA recebem apenas um aviso no lugar dela. As outras respostas são guardadas como sempre, mesmo quando contam o código com palavras comuns.',
  ],
  'A question that is not in English may first go to one of your AI providers, without any code, to be put into English for the search.': [
    'Вопрос не на английском может сначала уйти одному из ваших AI-провайдеров, без кода, чтобы перевести его для поиска.',
    '非英语的问题可能会先发送给你的某个 AI 提供商（不含任何代码），以便译成英语进行搜索。',
    '英語以外の質問は、検索用に英語へ訳すため、コードを含めずに先に AI プロバイダーの 1 つへ送られることがあります。',
    'Una pregunta que no está en inglés puede ir antes a uno de tus proveedores de IA, sin ningún código, para traducirla para la búsqueda.',
    'Uma pergunta que não está em inglês pode ir antes para um dos seus provedores de IA, sem nenhum código, para ser traduzida para a busca.',
  ],
  'Before it answers, the provider you allowed can get the names and first comments of up to 80 files that share words with the question, whatever its language. It picks the ones that fit, and may find that none does.': [
    'Перед ответом разрешённый вами провайдер может получить названия и первые комментарии файлов, где есть слова вопроса, не больше 80, на каком бы языке ни был вопрос. Он выбирает подходящие и может решить, что таких нет.',
    '回答之前，无论问题使用哪种语言，你允许的提供商都可能收到与问题有相同词语的文件（最多 80 个）的名称和开头的注释。由它选出合适的文件，也可能认为没有合适的。',
    '回答の前に、質問の言語にかかわらず、質問と同じ語を含むファイル（最大 80 件）の名前と最初のコメントが、許可したプロバイダーに送られることがあります。合うものが選ばれ、合うものがないと判断されることもあります。',
    'Antes de responder, el proveedor que has permitido puede recibir los nombres y los primeros comentarios de hasta 80 archivos que comparten palabras con la pregunta, sea cual sea su idioma. Elige los que sirven y puede decidir que ninguno sirve.',
    'Antes de responder, o provedor que você permitiu pode receber os nomes e os primeiros comentários de até 80 arquivos que têm palavras em comum com a pergunta, seja qual for o idioma dela. Ele escolhe os que servem e pode decidir que nenhum serve.',
  ],
  'This answer is about code in your local folders. Notes, exports and other AI providers get only a note in its place.': [
    'Этот ответ о коде из ваших локальных папок. В заметки, экспорт и другим AI-провайдерам вместо него попадает только пометка.',
    '此回答与你本地文件夹中的代码有关。笔记、导出和其他 AI 提供商只会得到一条说明。',
    'この回答はローカルフォルダーのコードについてのものです。ノート、エクスポート、ほかの AI プロバイダーには代わりにメモだけが渡されます。',
    'Esta respuesta trata sobre código de tus carpetas locales. Las notas, las exportaciones y otros proveedores de IA reciben solo una nota en su lugar.',
    'Esta resposta é sobre código das suas pastas locais. As notas, as exportações e outros provedores de IA recebem apenas um aviso no lugar dela.',
  ],
  'not found, so it is not searched': [
    'не найдена, поиск в ней не идёт', '未找到，因此不会搜索', '見つからないため検索されません', 'no se encuentra, así que no se busca en ella', 'não encontrada, então não é pesquisada',
  ],
  'No AI provider is connected yet. Add one in AI Providers, then choose here.': [
    'Пока не подключён ни один AI-провайдер. Добавьте его в разделе «AI-провайдеры» и выберите здесь.',
    '尚未连接任何 AI 提供商。请先在“AI 提供商”中添加，然后在此选择。',
    'AI プロバイダーがまだ接続されていません。「AI プロバイダー」で追加してから、ここで選択してください。',
    'Aún no hay ningún proveedor de IA conectado. Añade uno en AI Providers y luego elige aquí.',
    'Nenhum provedor de IA está conectado ainda. Adicione um em Provedores de IA e depois escolha aqui.',
  ],
  'The local Git folders could not be loaded.': [
    'Не удалось загрузить локальные папки Git.', '无法加载本地 Git 文件夹。', 'ローカル Git フォルダーを読み込めませんでした。', 'No se pudieron cargar las carpetas Git locales.', 'Não foi possível carregar as pastas Git locais.',
  ],
  'Git was not found on this computer, so these folders cannot be searched. Install Git, then open this page again.': [
    'На этом компьютере не найден Git, поэтому искать в папках нельзя. Установите Git и откройте эту страницу снова.',
    '这台电脑上没有找到 Git，因此无法搜索这些文件夹。请安装 Git，然后重新打开此页面。',
    'このパソコンに Git が見つからないため、フォルダーを検索できません。Git をインストールしてから、このページを開き直してください。',
    'No se encontró Git en este ordenador, así que no se puede buscar en estas carpetas. Instala Git y vuelve a abrir esta página.',
    'O Git não foi encontrado neste computador, então não é possível buscar nestas pastas. Instale o Git e abra esta página de novo.',
  ],
  '{folder} is not a Git checkout.': [
    '{folder} не является репозиторием Git.', '{folder} 不是 Git 仓库。', '{folder} は Git のチェックアウトではありません。', '{folder} no es un repositorio Git.', '{folder} não é um repositório Git.',
  ],
  'Git does not trust {folder} because another user owns it.': [
    'Git не доверяет папке {folder}: она принадлежит другому пользователю.',
    'Git 不信任 {folder}，因为它属于另一个用户。',
    '{folder} は別のユーザーが所有しているため、Git が信頼していません。',
    'Git no confía en {folder} porque pertenece a otro usuario.',
    'O Git não confia em {folder} porque ela pertence a outro usuário.',
  ],
  '{folder} was not added. A mode can have up to {max} folders.': [
    'Папка {folder} не добавлена. В одном режиме может быть до {max} папок.',
    '未添加 {folder}。每个模式最多可以有 {max} 个文件夹。',
    '{folder} は追加されませんでした。1 つのモードに追加できるフォルダーは {max} 個までです。',
    'No se añadió {folder}. Un modo puede tener hasta {max} carpetas.',
    '{folder} não foi adicionada. Um modo pode ter até {max} pastas.',
  ],
  'Turn off Undetectable to pick folders. The folder dialog would show in a screen share.': [
    'Чтобы выбрать папки, выключите «Скрыт от захвата». Окно выбора было бы видно при показе экрана.',
    '请先关闭“不可见”再选择文件夹。文件夹对话框会在屏幕共享中显示。',
    'フォルダーを選ぶには「検出不可」をオフにしてください。フォルダーのダイアログは画面共有に映ります。',
    'Desactiva Invisible para elegir carpetas. El cuadro de diálogo se vería al compartir pantalla.',
    'Desligue Indetectável para escolher pastas. A janela de seleção apareceria no compartilhamento de tela.',
  ],
  'This change could not be saved. Try again.': [
    'Не удалось сохранить изменение. Попробуйте ещё раз.', '无法保存此更改。请重试。', 'この変更を保存できませんでした。もう一度お試しください。', 'No se pudo guardar el cambio. Inténtalo de nuevo.', 'Não foi possível salvar a alteração. Tente de novo.',
  ],
  'The active mode changed, so nothing was saved. Check the list and try again.': [
    'Активный режим сменился, поэтому ничего не сохранено. Проверьте список и попробуйте ещё раз.',
    '当前模式已更改，因此没有保存任何内容。请检查列表后重试。',
    'アクティブなモードが変わったため、何も保存されませんでした。一覧を確認して、もう一度お試しください。',
    'El modo activo cambió, así que no se guardó nada. Revisa la lista e inténtalo de nuevo.',
    'O modo ativo mudou, então nada foi salvo. Confira a lista e tente de novo.',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const LOCAL_REPOS_EN = Object.freeze(Object.keys(ROWS));
export const LOCAL_REPOS_RU = column(0);
export const LOCAL_REPOS_ZH = column(1);
export const LOCAL_REPOS_JA = column(2);
export const LOCAL_REPOS_ES = column(3);
export const LOCAL_REPOS_PT = column(4);
