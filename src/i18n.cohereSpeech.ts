// src/i18n.cohereSpeech.ts
//
// Settings › Audio › Local Models: the strings the Cohere Transcribe models
// added to src/components/LocalWhisperModelPanel.tsx (the "One copy for both
// channels" row in the Speech Engine card, and the family line in the Model
// Library). English source → [ru, zh, ja, es, pt], one row per string. Same
// shape as src/i18n.answerLength.ts.
//
// The rows must match the strings the panel passes to t() exactly, the family
// note included (it reaches t() as `family.note`): src/components/__tests__/
// CohereSpeechStrings2026_12_16.test.mjs fails on a missing row or a leftover
// row. Model names and "Nano" stay as they are in every language.
//
// Older strings of this panel are not added here, they predate these models:
// "Speech Engine", "Split channels", "Model Library" and the card's first line
// are translated in Portuguese only; the speed and accuracy labels and the
// other families' lines in no language.

type Row = readonly [ru: string, zh: string, ja: string, es: string, pt: string];

const ROWS: Record<string, Row> = {
  'One copy for both channels': [
    'Одна копия на оба канала',
    '两个通道共用一份模型',
    '両チャンネルで1つのコピーを共有',
    'Una copia para ambos canales',
    'Uma cópia para os dois canais',
  ],
  'Microphone and system audio share one loaded copy of this model, which saves about 0.5 GB of memory with Nano and 1 GB with the larger model. When both sides talk at once, the second transcript arrives later.': [
    'Микрофон и системный звук используют одну загруженную копию этой модели. Это экономит около 0,5 ГБ памяти с Nano и 1 ГБ с большей моделью. Когда обе стороны говорят одновременно, вторая расшифровка приходит позже.',
    '麦克风和系统音频共用一份已加载的模型，使用 Nano 时可节省约 0.5 GB 内存，使用较大的模型时可节省约 1 GB。双方同时说话时，第二段转写会稍后出现。',
    'マイクとシステム音声が、読み込んだこのモデルの1つのコピーを共有します。Nano では約 0.5 GB、大きいモデルでは約 1 GB のメモリを節約できます。双方が同時に話すと、2つ目の文字起こしは遅れて届きます。',
    'El micrófono y el audio del sistema comparten una sola copia cargada de este modelo, lo que ahorra unos 0,5 GB de memoria con Nano y 1 GB con el modelo más grande. Cuando ambas partes hablan a la vez, la segunda transcripción llega más tarde.',
    'O microfone e o áudio do sistema compartilham uma única cópia carregada deste modelo, o que economiza cerca de 0,5 GB de memória com o Nano e 1 GB com o modelo maior. Quando os dois lados falam ao mesmo tempo, a segunda transcrição chega depois.',
  ],
  'Set by the NATIVELY_COHERE_SHARED_WORKER environment variable': [
    'Задано переменной окружения NATIVELY_COHERE_SHARED_WORKER',
    '由环境变量 NATIVELY_COHERE_SHARED_WORKER 设定',
    '環境変数 NATIVELY_COHERE_SHARED_WORKER で設定されています',
    'Definido por la variable de entorno NATIVELY_COHERE_SHARED_WORKER',
    'Definido pela variável de ambiente NATIVELY_COHERE_SHARED_WORKER',
  ],
  '14 languages with auto detect. Nano is the faster of the two': [
    '14 языков с автоопределением. Nano быстрее из двух',
    '支持 14 种语言并自动检测。Nano 是两者中更快的',
    '14言語に対応、自動検出つき。Nano のほうが高速です',
    '14 idiomas con detección automática. Nano es el más rápido de los dos',
    '14 idiomas com detecção automática. O Nano é o mais rápido dos dois',
  ],
};

function column(i: 0 | 1 | 2 | 3 | 4): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [en, row] of Object.entries(ROWS)) out[en] = row[i];
  return out;
}

export const COHERE_SPEECH_EN = Object.freeze(Object.keys(ROWS));
export const COHERE_SPEECH_RU = column(0);
export const COHERE_SPEECH_ZH = column(1);
export const COHERE_SPEECH_JA = column(2);
export const COHERE_SPEECH_ES = column(3);
export const COHERE_SPEECH_PT = column(4);
