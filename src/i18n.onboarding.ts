// src/i18n.onboarding.ts
//
// The first-launch welcome, the shortcut tour and the demo overlay beside them
// (src/components/onboarding). English source → [ru, zh, ja, es, pt], one row per
// string, so a language can never miss a row the others have.
//
// Placeholders — {n}, {total}, {keys}, {terms}, {privacy} — are filled by
// src/components/onboarding/i18nText.tsx. They stay in the translation so word
// order can follow the language (zh/ja put the number first, es/ru do not).
//
// Spread into src/i18n.tables.ts AFTER each *_GENERATED file and BEFORE the
// hand-authored block, so a row here also fills a key the generated file lists
// untranslated. A key the generated files already translate is left out on
// purpose, so their wording stands.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  // ── Welcome ──
  'Welcome to Natively': ['Добро пожаловать в Natively', '欢迎使用 Natively', 'Natively へようこそ', 'Te damos la bienvenida a Natively', 'Bem-vindo ao Natively'],
  'Real-time help,': ['Помощь в реальном времени,', '实时协助，', 'リアルタイムのサポートを、', 'Ayuda en tiempo real,', 'Ajuda em tempo real,'],
  'in every meeting.': ['на каждой встрече.', '尽在每场会议。', 'すべての会議で。', 'en cada reunión.', 'em cada reunião.'],
  'Natively listens along, answers the question in front of you, and can stay hidden from screen sharing.': [
    'Natively слушает разговор, отвечает на заданный вам вопрос и может оставаться скрытым при демонстрации экрана.',
    'Natively 全程聆听，回答摆在你面前的问题，并且可以在屏幕共享时保持隐藏。',
    'Natively は会話を聞き取り、目の前の質問に答え、画面共有中は表示されないようにもできます。',
    'Natively escucha la conversación, responde la pregunta que tienes delante y puede permanecer oculto al compartir pantalla.',
    'O Natively acompanha tudo, responde à pergunta que está na sua frente e pode ficar oculto no compartilhamento de tela.',
  ],
  'Get started': ['Начать', '开始使用', '始める', 'Empezar', 'Começar'],
  // The clock starts with the first meeting and runs for 30 minutes, across
  // meetings: "includes" read as if the minutes belonged to that one meeting.
  'Your 30 free minutes start with your first meeting. No card needed.': [
    'Ваши 30 бесплатных минут начнутся с первой встречи. Карта не нужна.',
    '30 分钟免费时长从你的第一次会议开始计时，无需绑卡。',
    '30 分の無料時間は、最初のミーティングの開始とともに始まります。カードは不要です。',
    'Tus 30 minutos gratis empiezan con tu primera reunión. Sin tarjeta.',
    'Seus 30 minutos grátis começam com a sua primeira reunião. Sem precisar de cartão.',
  ],
  'Watch a 9-minute demo': ['Смотреть 9-минутное демо', '观看 9 分钟演示', '9 分のデモを見る', 'Ver una demo de 9 minutos', 'Assistir a uma demonstração de 9 minutos'],
  'By continuing, you agree to our {terms} and {privacy}.': [
    'Продолжая, вы принимаете наши {terms} и {privacy}.',
    '继续即表示你同意我们的{terms}和{privacy}。',
    '続行すると、{terms}および{privacy}に同意したものとみなされます。',
    'Al continuar, aceptas nuestros {terms} y nuestra {privacy}.',
    'Ao continuar, você concorda com nossos {terms} e nossa {privacy}.',
  ],
  'Terms & Conditions': ['Условия использования', '服务条款', '利用規約', 'Términos y condiciones', 'Termos e Condições'],
  'Privacy Policy': ['Политику конфиденциальности', '隐私政策', 'プライバシーポリシー', 'Política de privacidad', 'Política de Privacidade'],

  // ── Tour ──
  'Step {n} of {total}': ['Шаг {n} из {total}', '第 {n} 步，共 {total} 步', 'ステップ {n} / {total}', 'Paso {n} de {total}', 'Etapa {n} de {total}'],
  'Show or hide Natively': ['Показать или скрыть Natively', '显示或隐藏 Natively', 'Natively を表示／非表示', 'Mostrar u ocultar Natively', 'Mostrar ou ocultar o Natively'],
  'Tap it again to bring the overlay back. Works from any app.': [
    'Нажмите ещё раз, чтобы вернуть оверлей. Работает из любого приложения.',
    '再按一次即可让悬浮窗重新出现，在任何应用中都有效。',
    'もう一度押すとオーバーレイが戻ります。どのアプリからでも使えます。',
    'Púlsalo de nuevo para recuperar el overlay. Funciona desde cualquier app.',
    'Toque novamente para trazer o overlay de volta. Funciona em qualquer app.',
  ],
  'Get the answer': ['Получите ответ', '获取答案', '答えを得る', 'Obtén la respuesta', 'Obtenha a resposta'],
  'Natively answers the question you were just asked.': [
    'Natively отвечает на вопрос, который вам только что задали.',
    'Natively 会回答刚刚向你提出的问题。',
    'Natively が、たった今聞かれた質問に答えます。',
    'Natively responde a la pregunta que acaban de hacerte.',
    'O Natively responde à pergunta que acabaram de fazer.',
  ],
  'Show it your screen': ['Покажите ему свой экран', '让它看到你的屏幕', '画面を見せる', 'Muéstrale tu pantalla', 'Mostre sua tela'],
  'Takes a screenshot so Natively can read what you see.': [
    'Делает снимок экрана, чтобы Natively видел то же, что и вы.',
    '截取屏幕，让 Natively 看到你所看到的内容。',
    'スクリーンショットを撮り、あなたが見ているものを Natively が読み取れるようにします。',
    'Hace una captura para que Natively lea lo que ves.',
    'Tira uma captura de tela para o Natively ler o que você está vendo.',
  ],
  'Try {keys}': ['Попробовать {keys}', '试试 {keys}', '{keys} を試す', 'Probar {keys}', 'Experimente {keys}'],
  'That’s it. Watch the overlay on the right.': [
    'Готово. Смотрите на оверлей справа.',
    '完成！请看右侧的悬浮窗。',
    'できました。右のオーバーレイをご覧ください。',
    'Listo. Mira el overlay de la derecha.',
    'É isso. Veja o overlay à direita.',
  ],
  'Try it now: press {keys} on your keyboard, or click the keys.': [
    'Попробуйте: нажмите {keys} на клавиатуре или кликните по клавишам.',
    '现在试试：在键盘上按 {keys}，或直接点击按键。',
    '試してみましょう：キーボードで {keys} を押すか、キーをクリックしてください。',
    'Pruébalo ahora: pulsa {keys} en el teclado o haz clic en las teclas.',
    'Experimente agora: pressione {keys} no teclado ou clique nas teclas.',
  ],
  'Skip': ['Пропустить', '跳过', 'スキップ', 'Omitir', 'Pular'],
  'Next': ['Далее', '下一步', '次へ', 'Siguiente', 'Avançar'],
  'Start using Natively': ['Начать пользоваться Natively', '开始使用 Natively', 'Natively を使い始める', 'Empezar a usar Natively', 'Começar a usar o Natively'],

  // ── The call and the overlay beside it ──
  'Overlay hidden. Press {keys} to bring it back.': [
    'Оверлей скрыт. Нажмите {keys}, чтобы вернуть его.',
    '悬浮窗已隐藏。按 {keys} 即可恢复。',
    'オーバーレイを非表示にしました。{keys} で元に戻せます。',
    'Overlay oculto. Pulsa {keys} para recuperarlo.',
    'Overlay oculto. Pressione {keys} para trazê-lo de volta.',
  ],
  'A video call with two participants': [
    'Видеозвонок с двумя участниками', '两位参与者的视频通话', '2 人が参加しているビデオ通話', 'Una videollamada con dos participantes',
    'Uma videochamada com dois participantes',
  ],
  'What should I say?': ['Что мне ответить?', '我该怎么说？', '何と答えればいいですか？', '¿Qué debería decir?', 'O que devo dizer?'],
  'What should I say about this?': ['Что мне сказать об этом?', '关于这个我该怎么说？', 'これについて何と答えればいいですか？', '¿Qué debería decir sobre esto?', 'O que devo dizer sobre isso?'],
  'Thinking': ['Думаю', '思考中', '考え中', 'Pensando', 'Pensando'],
  // "N screenshots attached": Russian counts take three forms, so it is phrased as a label and a number.
  '{n} screenshot attached': ['Прикреплено скриншотов: {n}', '已附加 {n} 张截图', 'スクリーンショット {n} 枚を添付', '{n} captura adjunta', '{n} captura de tela anexada'],
  '{n} screenshots attached': ['Прикреплено скриншотов: {n}', '已附加 {n} 张截图', 'スクリーンショット {n} 枚を添付', '{n} capturas adjuntas', '{n} capturas de tela anexadas'],

  // The answers the demo gives.
  'I’d say a process has its own memory, while the threads inside it share one. That makes threads cheaper to start and switch between, but they have to coordinate access to shared data.': [
    'Я бы сказал, что у процесса своя память, а потоки внутри него используют одну общую. Поэтому потоки дешевле запускать и переключать, но им приходится согласовывать доступ к общим данным.',
    '我会说，进程拥有自己的内存，而其中的线程共享同一块内存。这使线程的创建和切换成本更低，但它们必须协调对共享数据的访问。',
    'こう答えるとよいでしょう。プロセスは独自のメモリを持ち、その中のスレッドは同じメモリを共有します。そのためスレッドは起動も切り替えも軽い一方、共有データへのアクセスを調整する必要があります。',
    'Diría que un proceso tiene su propia memoria, mientras que los hilos que contiene comparten una sola. Eso hace que los hilos sean más baratos de crear y de alternar, pero tienen que coordinar el acceso a los datos compartidos.',
    'Eu diria que um processo tem sua própria memória, enquanto as threads dentro dele compartilham uma só. Isso torna as threads mais baratas de iniciar e alternar, mas elas precisam coordenar o acesso aos dados compartilhados.',
  ],
  'I’d start with the index: it lets the database jump straight to the rows it needs instead of scanning the whole table, which is what keeps our lookups fast as data grows.': [
    'Я бы начал с индекса: он позволяет базе данных сразу перейти к нужным строкам, а не сканировать всю таблицу, — именно поэтому поиск остаётся быстрым по мере роста данных.',
    '我会从索引说起：它让数据库直接跳到所需的行，而不必扫描整张表，这正是数据量增长时查询依然很快的原因。',
    'まずインデックスから説明するとよいでしょう。テーブル全体をスキャンせず、必要な行に直接アクセスできるため、データが増えても検索が速いままです。',
    'Empezaría por el índice: permite que la base de datos salte directamente a las filas que necesita en lugar de recorrer toda la tabla, y eso es lo que mantiene rápidas nuestras búsquedas a medida que crecen los datos.',
    'Eu começaria pelo índice: ele permite que o banco de dados vá direto às linhas de que precisa em vez de varrer a tabela inteira, o que mantém nossas consultas rápidas conforme os dados crescem.',
  ],
  'From what’s on screen, I’d point to the numbers in the second column: they’re trending up week over week, and I can walk through what’s driving that.': [
    'Судя по экрану, я бы указал на цифры во втором столбце: они растут неделя за неделей, и я могу объяснить, что за этим стоит.',
    '从屏幕上看，我会指出第二列的数字：它们逐周上升，我可以说明背后的原因。',
    '画面を見る限り、2 列目の数字に注目するとよいでしょう。週ごとに増加しており、その要因も説明できます。',
    'Por lo que se ve en pantalla, señalaría las cifras de la segunda columna: van al alza semana tras semana y puedo explicar qué las impulsa.',
    'Pelo que está na tela, eu destacaria os números da segunda coluna: eles estão subindo semana após semana, e posso explicar o que está impulsionando isso.',
  ],

  // The voice button, Speak (was Answer until 2026-10-30), here and in the
  // real overlay, which reads this row too, as do its screenshot tray and its
  // shortcut in Settings.
  'Speak': ['Сказать', '说话', '話す', 'Hablar', 'Falar'],
  'Type a question or click Speak': [
    'Введите вопрос или нажмите «Сказать»', '输入问题，或点击“说话”', '質問を入力するか、［話す］をクリックしてください', 'Escribe una pregunta o pulsa Hablar',
    'Digite uma pergunta ou clique em Falar',
  ],
  // ── First-run guide (components/guide) ──
  'Your first meeting': ['Ваша первая встреча', '你的第一场会议', 'はじめての会議', 'Tu primera reunión', 'Sua primeira reunião'],
  'Start your first meeting.': ['Начните свою первую встречу.', '开始你的第一场会议。', 'はじめての会議を開始しましょう。', 'Empieza tu primera reunión.', 'Inicie sua primeira reunião.'],
  // Step 1: the first meeting plays the demo film in the browser (Evin, 2026-11-15).
  'Your free trial covers it. Start now: the Natively demo plays in your browser so you can watch it work.': ['Бесплатный пробный период это покрывает. Начните сейчас: демо Natively откроется в браузере, и вы увидите, как он работает.', '免费试用已包含。现在就开始：Natively 演示会在浏览器中播放，让你看看它如何工作。', '無料トライアルで使えます。今すぐ開始すると、Natively のデモがブラウザで再生され、動く様子を見られます。', 'Tu prueba gratuita lo cubre. Empieza ahora: la demo de Natively se reproduce en tu navegador para que veas cómo funciona.', 'Seu período de teste grátis cobre isso. Comece agora: a demonstração do Natively é exibida no seu navegador para você ver como funciona.'],
  'Your plan covers it. Start now: the Natively demo plays in your browser so you can watch it work.': ['Ваш тариф это покрывает. Начните сейчас: демо Natively откроется в браузере, и вы увидите, как он работает.', '你的套餐已包含。现在就开始：Natively 演示会在浏览器中播放，让你看看它如何工作。', 'ご利用のプランで使えます。今すぐ開始すると、Natively のデモがブラウザで再生され、動く様子を見られます。', 'Tu plan lo cubre. Empieza ahora: la demo de Natively se reproduce en tu navegador para que veas cómo funciona.', 'Seu plano cobre isso. Comece agora: a demonstração do Natively é exibida no seu navegador para você ver como funciona.'],
  // The first meeting's Stop, locked for 30 s while the demo plays (TopPill, NotesWindow).
  // The film's autoplay was blocked: nothing heard 8 s in (OverlayGuide).
  'No sound yet? Press play on the Natively demo in your browser.': ['Звука пока нет? Нажмите «Воспроизвести» в демо Natively в браузере.', '还没有声音？请在浏览器中播放 Natively 演示。', 'まだ音が聞こえませんか？ブラウザで Natively のデモを再生してください。', '¿Aún sin sonido? Pulsa reproducir en la demo de Natively en tu navegador.', 'Ainda sem som? Dê play na demonstração do Natively no seu navegador.'],
  'Open the demo': ['Открыть демо', '打开演示', 'デモを開く', 'Abrir la demo', 'Abrir a demonstração'],
  'Press the stop button ■ in the bar at the bottom. Natively writes up your notes.': ['Нажмите кнопку остановки ■ в панели внизу. Natively составит заметки.', '点击底部栏中的停止按钮 ■。Natively 会整理好你的笔记。', '下のバーにある停止ボタン ■ を押してください。Natively がノートをまとめます。', 'Pulsa el botón de parar ■ en la barra de abajo. Natively redacta tus notas.', 'Pressione o botão de parar ■ na barra na parte inferior. O Natively escreve suas notas.'],
  'Stop unlocks in {n} s': ['Остановить можно через {n} с', '{n} 秒后可停止', '{n} 秒後に停止できます', 'Podrás detener en {n} s', 'Parar é liberado em {n} s'],
  'Waiting for you': ['Ждём вас', '等你操作', '操作を待っています', 'Esperándote', 'Aguardando você'],
  'Skip guide': ['Пропустить гид', '跳过引导', 'ガイドをスキップ', 'Saltar guía', 'Pular guia'],
  '{n} of {total}': ['{n} из {total}', '{n}/{total}', '{n}/{total}', '{n} de {total}', '{n} de {total}'],
  'Done': ['Готово', '完成', '完了', 'Hecho', 'Concluído'],
  'What to answer': ['Что ответить', '如何回答', '何と答えるか', 'Qué responder', 'O que responder'],
  'They just asked you something.': ['Вам только что задали вопрос.', '对方刚刚问了你一个问题。', '今、質問されました。', 'Te acaban de preguntar algo.', 'Acabaram de fazer uma pergunta a você.'],
  'Press the keys. Natively writes your reply from the conversation.': ['Нажмите клавиши. Natively напишет ответ по ходу разговора.', '按下快捷键。Natively 会根据对话为你写出回答。', 'キーを押すと、Natively が会話から返答を作成します。', 'Pulsa las teclas. Natively escribe tu respuesta a partir de la conversación.', 'Pressione as teclas. O Natively escreve sua resposta com base na conversa.'],
  'Not on a call? Play any interview video, or ask a question out loud.': ['Не на звонке? Включите любое видео с собеседованием или задайте вопрос вслух.', '不在通话中？播放任意面试视频，或大声提一个问题。', '通話中ではありませんか？面接の動画を再生するか、声に出して質問してください。', '¿No estás en una llamada? Reproduce cualquier vídeo de entrevista o haz una pregunta en voz alta.', 'Não está em uma chamada? Reproduza qualquer vídeo de entrevista ou faça uma pergunta em voz alta.'],
  'Screenshots': ['Скриншоты', 'Screenshots', 'スクリーンショット', 'Screenshots', 'Capturas de tela'],
  'Show Natively your screen.': ['Покажите Natively свой экран.', '让 Natively 看到你的屏幕。', 'Natively に画面を見せましょう。', 'Muéstrale tu pantalla a Natively.', 'Mostre sua tela ao Natively.'],
  'Whole screen': ['Весь экран', '整个屏幕', '画面全体', 'Pantalla completa', 'Tela inteira'],
  'Drag an area': ['Выделить область', '拖选区域', '範囲をドラッグ', 'Arrastra un área', 'Arrastar uma área'],
  'Notepad': ['Блокнот', '记事本', 'メモ帳', 'Bloc de notas', 'Bloco de notas'],
  'This is your meeting overlay.': ['Это ваш оверлей встречи.', '这是你的会议浮窗。', 'これがミーティングのオーバーレイです。', 'Esta es tu superposición de reunión.', 'Este é o seu overlay de reunião.'],
  'Answers, screenshots and chat show up here, over your call.': ['Ответы, скриншоты и чат появляются здесь, поверх звонка.', '回答、截图和聊天都会显示在这里，悬浮在通话之上。', '回答、スクリーンショット、チャットは通話の上のここに表示されます。', 'Las respuestas, las capturas y el chat aparecen aquí, sobre tu llamada.', 'Respostas, capturas de tela e chat aparecem aqui, sobre a sua chamada.'],
  'Now try the notepad.': ['Теперь попробуйте блокнот.', '现在试试记事本。', '次はノートパッドを試しましょう。', 'Ahora prueba el bloc de notas.', 'Agora experimente o bloco de notas.'],
  'Pick Notepad. Your next meeting opens there: write while you talk, and Ask with recipes.': ['Выберите «Блокнот». Следующая встреча откроется там: пишите, пока говорите, и спрашивайте с рецептами.', '选择“记事本”。下一场会议会在那里打开：边聊边记，并用配方提问。', '「ノートパッド」を選んでください。次の会議はそこで開きます。話しながら書き、レシピで質問できます。', 'Elige Bloc de notas. Tu próxima reunión se abrirá ahí: escribe mientras hablas y pregunta con recetas.', 'Escolha Bloco de notas. Sua próxima reunião abre nele: escreva enquanto fala e use o Perguntar com receitas.'],
  'Start Natively again.': ['Снова запустите Natively.', '再次启动 Natively。', 'もう一度 Natively を開始しましょう。', 'Inicia Natively de nuevo.', 'Inicie o Natively novamente.'],
  'This time your meeting opens in the notepad.': ['На этот раз встреча откроется в блокноте.', '这次会议会在记事本中打开。', '今回は会議がノートパッドで開きます。', 'Esta vez tu reunión se abre en el bloc de notas.', 'Desta vez, sua reunião abre no bloco de notas.'],
  'Ask about the meeting.': ['Спросите о встрече.', '询问这场会议。', '会議について質問しましょう。', 'Pregunta sobre la reunión.', 'Pergunte sobre a reunião.'],
  'Click Ask anything. It knows everything said so far.': ['Нажмите «Спросить что угодно». Он знает всё, что уже было сказано.', '点击“随便问”。它知道到目前为止说过的一切。', '「何でも質問」をクリック。ここまでの会話をすべて把握しています。', 'Haz clic en Pregunta lo que quieras. Sabe todo lo dicho hasta ahora.', 'Clique em Pergunte qualquer coisa. Ele sabe tudo que foi dito até agora.'],
  'Try a recipe.': ['Попробуйте рецепт.', '试试一个配方。', 'レシピを試しましょう。', 'Prueba una receta.', 'Experimente uma receita.'],
  'Recipes are ready-made asks. Pick one, or type / to see them all.': ['Рецепты — это готовые вопросы. Выберите один или введите /, чтобы увидеть все.', '配方是现成的提问。选一个，或输入 / 查看全部。', 'レシピは用意された質問です。1 つ選ぶか、/ を入力してすべて表示します。', 'Las recetas son preguntas listas. Elige una o escribe / para verlas todas.', 'Receitas são perguntas prontas. Escolha uma ou digite / para ver todas.'],
  'Your notepad meeting, written up.': ['Ваша встреча в блокноте, оформлена.', '你的记事本会议，已整理好。', 'ノートパッドの会議をまとめました。', 'Tu reunión del bloc de notas, redactada.', 'Sua reunião no bloco de notas, redigida.'],
  'Your notes, the summary and Ask’s answers are saved together. Find them any time on Home.': ['Ваши заметки, сводка и ответы «Спросить» сохранены вместе. Их всегда можно найти на главной.', '你的笔记、摘要和提问的回答都保存在一起。随时可在主页找到。', 'メモ、要約、質問への回答はまとめて保存されます。ホームでいつでも見られます。', 'Tus notas, el resumen y las respuestas de Pregunta se guardan juntos. Encuéntralos en Inicio cuando quieras.', 'Suas notas, o resumo e as respostas do Perguntar são salvos juntos. Encontre-os a qualquer momento na Página inicial.'],
  'Press the stop button ■ in the bar at the top. Natively writes up your notes.': ['Нажмите кнопку остановки ■ на панели сверху. Natively оформит ваши заметки.', '按顶部栏中的停止按钮 ■。Natively 会整理好你的笔记。', '上のバーの停止ボタン ■ を押してください。Natively がメモをまとめます。', 'Pulsa el botón de detener ■ en la barra superior. Natively redacta tus notas.', 'Pressione o botão de parar ■ na barra na parte superior. O Natively escreve suas notas.'],
  'Write while you talk.': ['Пишите, пока говорите.', '边聊边记。', '話しながら書きましょう。', 'Escribe mientras hablas.', 'Escreva enquanto fala.'],
  'Open notepad': ['Открыть блокнот', '打开记事本', 'メモ帳を開く', 'Abrir bloc de notas', 'Abrir bloco de notas'],
  'Click “Write notes” at the top of the page and type a line.': ['Нажмите «Write notes» вверху страницы и напишите строку.', '点击页面顶部的“Write notes”，写下一行。', 'ページ上部の「Write notes」をクリックして、一行書いてください。', 'Haz clic en «Write notes» en la parte superior de la página y escribe una línea.', 'Clique em “Escrever notas” na parte superior da página e digite uma linha.'],
  'Stop the meeting when you’re ready.': ['Остановите встречу, когда будете готовы.', '准备好后结束会议。', '準備ができたら会議を終了してください。', 'Detén la reunión cuando quieras.', 'Encerre a reunião quando estiver pronto.'],
  'Natively writes up your notes as soon as it stops.': ['Natively составит заметки сразу после остановки.', '会议一结束，Natively 就会整理好笔记。', '終了するとすぐに Natively がメモをまとめます。', 'Natively redacta tus notas en cuanto se detiene.', 'O Natively escreve suas notas assim que a reunião termina.'],
  'Meeting notes': ['Заметки о встрече', 'Meeting notes', '会議メモ', 'Meeting notes', 'Notas da reunião'],
  'Your meeting, written up.': ['Ваша встреча — в заметках.', '你的会议，已整理好。', '会議の内容をまとめました。', 'Tu reunión, por escrito.', 'Sua reunião, redigida.'],
  'The summary and the full transcript are saved here. Find them any time on Home.': ['Здесь сохранены сводка и полная расшифровка. Их всегда можно найти на главной.', '摘要和完整转录都保存在这里。随时可在主页找到。', '要約と全文の文字起こしはここに保存されます。いつでもホームから見られます。', 'El resumen y la transcripción completa se guardan aquí. Encuéntralos cuando quieras en Inicio.', 'O resumo e a transcrição completa são salvos aqui. Encontre-os a qualquer momento na Página inicial.'],
  'Free trial': ['Бесплатный пробный период', '免费试用', '無料トライアル', 'Prueba gratuita', 'Teste grátis'],
  'Your free trial is almost used up.': ['Бесплатный пробный период почти закончился.', '你的免费试用快用完了。', '無料トライアルの残りがわずかです。', 'Tu prueba gratuita casi se ha agotado.', 'Seu período de teste grátis está quase acabando.'],
  'Your free trial is used up.': ['Бесплатный пробный период закончился.', '你的免费试用已用完。', '無料トライアルを使い切りました。', 'Tu prueba gratuita se ha agotado.', 'Seu período de teste grátis acabou.'],
  'Your free trial isn’t available on this device.': ['Бесплатный пробный период недоступен на этом устройстве.', '此设备无法使用免费试用。', 'このデバイスでは無料トライアルを利用できません。', 'Tu prueba gratuita no está disponible en este dispositivo.', 'Seu teste grátis não está disponível neste dispositivo.'],
  'Keep Natively Pro after your trial.': ['Сохраните Natively Pro после пробного периода.', '试用结束后继续使用 Natively Pro。', 'トライアル後も Natively Pro を使い続けましょう。', 'Conserva Natively Pro después de tu prueba.', 'Continue com o Natively Pro após o período de teste.'],
  'About {n} min left.': ['Осталось около {n} мин.', '大约还剩 {n} 分钟。', '残り約 {n} 分です。', 'Quedan unos {n} min.', 'Restam cerca de {n} min.'],
  'Pick a plan on the right to keep Natively Pro. Or use your own AI keys, free.': ['Выберите план справа, чтобы сохранить Natively Pro. Или используйте свои ключи ИИ бесплатно.', '在右侧选择套餐以继续使用 Natively Pro。或免费使用你自己的 AI 密钥。', '右のプランを選んで Natively Pro を続けましょう。または、ご自身の AI キーを無料で使えます。', 'Elige un plan a la derecha para conservar Natively Pro. O usa tus propias claves de IA, gratis.', 'Escolha um plano à direita para continuar com o Natively Pro. Ou use suas próprias chaves de IA, grátis.'],
  'Use my own keys': ['Использовать свои ключи', '使用我自己的密钥', '自分のキーを使う', 'Usar mis propias claves', 'Usar minhas chaves'],
  'Natively Pro': ['Natively Pro', 'Natively Pro', 'Natively Pro', 'Natively Pro', 'Natively Pro'],
  'Thanks. You’re all set.': ['Спасибо. Всё готово.', '谢谢，一切就绪。', 'ありがとうございます。準備完了です。', 'Gracias. Ya está todo listo.', 'Obrigado. Está tudo pronto.'],
  'Your plan covers the AI and speech-to-text. Start a meeting any time.': ['Ваш план включает ИИ и распознавание речи. Начинайте встречу когда угодно.', '你的套餐已包含 AI 和语音转文字。随时开始会议。', 'プランには AI と音声文字変換が含まれます。いつでも会議を開始できます。', 'Tu plan incluye la IA y la transcripción de voz. Empieza una reunión cuando quieras.', 'Seu plano cobre a IA e a transcrição de fala. Inicie uma reunião quando quiser.'],
  'Your own keys': ['Ваши ключи', '你自己的密钥', '自分のキー', 'Tus propias claves', 'Suas próprias chaves'],
  'Set up Natively your way.': ['Настройте Natively под себя.', '按你的方式设置 Natively。', 'Natively を自分好みに設定しましょう。', 'Configura Natively a tu manera.', 'Configure o Natively do seu jeito.'],
  'An AI provider is all you need. Speech-to-text and retrieval make it better.': ['Достаточно провайдера ИИ. Распознавание речи и поиск по документам сделают работу лучше.', '只需一个 AI 提供商即可。语音转文字和检索会让它更好用。', '必要なのは AI プロバイダーだけです。音声文字変換と検索でさらに便利になります。', 'Solo necesitas un proveedor de IA. La transcripción de voz y la búsqueda lo mejoran.', 'Um provedor de IA é tudo de que você precisa. Transcrição de fala e recuperação deixam tudo melhor.'],
  'AI provider': ['Провайдер ИИ', 'AI 提供商', 'AI プロバイダー', 'Proveedor de IA', 'Provedor de IA'],
  'Paste a key': ['Вставьте ключ', '粘贴密钥', 'キーを貼り付け', 'Pega una clave', 'Cole uma chave'],
  'Speech-to-text': ['Распознавание речи', '语音转文字', '音声文字変換', 'Transcripción de voz', 'Transcrição de fala'],
  'Pick one': ['Выберите', '选择一个', '1つ選択', 'Elige uno', 'Escolha um'],
  'Retrieval': ['Поиск по документам', '检索', '検索', 'Búsqueda', 'Recuperação'],
  'Optional': ['Необязательно', '可选', '任意', 'Opcional', 'Opcional'],
  'Keep Natively Pro.': ['Сохраните Natively Pro.', '继续使用 Natively Pro。', 'Natively Pro を使い続けましょう。', 'Conserva Natively Pro.', 'Continue com o Natively Pro.'],
  'Continue the guide': ['Продолжить гид', '继续引导', 'ガイドを続ける', 'Continuar la guía', 'Continuar o guia'],
  'Show the guide again': ['Показать гид снова', '再次显示引导', 'ガイドをもう一度表示', 'Mostrar la guía otra vez', 'Mostrar o guia novamente'],
  'Walks you through your first meeting, one step at a time.': ['Проведёт вас через первую встречу шаг за шагом.', '一步步带你完成第一场会议。', 'はじめての会議を一歩ずつ案内します。', 'Te acompaña en tu primera reunión, paso a paso.', 'Orienta você na sua primeira reunião, um passo de cada vez.'],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const ONBOARDING_RU = column(0);
export const ONBOARDING_ZH = column(1);
export const ONBOARDING_JA = column(2);
export const ONBOARDING_ES = column(3);
export const ONBOARDING_PT = column(4);
