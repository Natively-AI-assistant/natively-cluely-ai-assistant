import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { RU_GENERATED } from './i18n.ru.generated';
import { RU_GENERATED2 } from './i18n.ru.generated2';
import { ZH_GENERATED } from './i18n.zh.generated';
import { JA_GENERATED } from './i18n.ja.generated';
import { ES_GENERATED } from './i18n.es.generated';
import { PT_GENERATED } from './i18n.pt.generated';
import { ONBOARDING_RU, ONBOARDING_ZH, ONBOARDING_JA, ONBOARDING_ES, ONBOARDING_PT } from './i18n.onboarding';
import { DIRECT_ASSIST_RU, DIRECT_ASSIST_ZH, DIRECT_ASSIST_JA, DIRECT_ASSIST_ES, DIRECT_ASSIST_PT } from './i18n.directAssist';
import { CREDENTIAL_STORES_RU, CREDENTIAL_STORES_ZH, CREDENTIAL_STORES_JA, CREDENTIAL_STORES_ES, CREDENTIAL_STORES_PT } from './i18n.credentialStores';
import { TRIAL_NOTICE_RU, TRIAL_NOTICE_ZH, TRIAL_NOTICE_JA, TRIAL_NOTICE_ES, TRIAL_NOTICE_PT } from './i18n.trial';
import { ASSIST_RU, ASSIST_ZH, ASSIST_JA, ASSIST_ES, ASSIST_PT } from './i18n.assist';
import { AMBIENT_CHAT_RU, AMBIENT_CHAT_ZH, AMBIENT_CHAT_JA, AMBIENT_CHAT_ES, AMBIENT_CHAT_PT } from './i18n.ambientChat';
import { STT_STATUS_RU, STT_STATUS_ZH, STT_STATUS_JA, STT_STATUS_ES, STT_STATUS_PT } from './i18n.sttStatus';
import { SCREENSHOT_SCREEN_RU, SCREENSHOT_SCREEN_ZH, SCREENSHOT_SCREEN_JA, SCREENSHOT_SCREEN_ES, SCREENSHOT_SCREEN_PT } from './i18n.screenshotScreen';
import { ACTIVE_WINDOW_SCREENSHOT_RU, ACTIVE_WINDOW_SCREENSHOT_ZH, ACTIVE_WINDOW_SCREENSHOT_JA, ACTIVE_WINDOW_SCREENSHOT_ES, ACTIVE_WINDOW_SCREENSHOT_PT } from './i18n.activeWindowScreenshot';
import { SCREENSHOT_QUESTION_RU, SCREENSHOT_QUESTION_ZH, SCREENSHOT_QUESTION_JA, SCREENSHOT_QUESTION_ES, SCREENSHOT_QUESTION_PT } from './i18n.screenshotQuestion';
import { ANSWER_LENGTH_RU, ANSWER_LENGTH_ZH, ANSWER_LENGTH_JA, ANSWER_LENGTH_ES, ANSWER_LENGTH_PT } from './i18n.answerLength';
import { ANSWER_START_IN_VIEW_RU, ANSWER_START_IN_VIEW_ZH, ANSWER_START_IN_VIEW_JA, ANSWER_START_IN_VIEW_ES, ANSWER_START_IN_VIEW_PT } from './i18n.answerStartInView';
import { OVERLAY_TEXT_SIZE_RU, OVERLAY_TEXT_SIZE_ZH, OVERLAY_TEXT_SIZE_JA, OVERLAY_TEXT_SIZE_ES, OVERLAY_TEXT_SIZE_PT } from './i18n.overlayTextSize';
import { COHERE_SPEECH_RU, COHERE_SPEECH_ZH, COHERE_SPEECH_JA, COHERE_SPEECH_ES, COHERE_SPEECH_PT } from './i18n.cohereSpeech';
import { KEY_RESEND_RU, KEY_RESEND_ZH, KEY_RESEND_JA, KEY_RESEND_ES, KEY_RESEND_PT } from './i18n.keyResend';
import { KEY_ARRIVAL_RU, KEY_ARRIVAL_ZH, KEY_ARRIVAL_JA, KEY_ARRIVAL_ES, KEY_ARRIVAL_PT } from './i18n.keyArrival';
import { OWN_KEY_REFUSED_RU, OWN_KEY_REFUSED_ZH, OWN_KEY_REFUSED_JA, OWN_KEY_REFUSED_ES, OWN_KEY_REFUSED_PT } from './i18n.ownKeyRefused';
import { PURCHASE_REASON_RU, PURCHASE_REASON_ZH, PURCHASE_REASON_JA, PURCHASE_REASON_ES, PURCHASE_REASON_PT } from './i18n.purchaseReason';
import { FOUND_US_RU, FOUND_US_ZH, FOUND_US_JA, FOUND_US_ES, FOUND_US_PT } from './i18n.foundUs';
import { LOCAL_REPOS_RU, LOCAL_REPOS_ZH, LOCAL_REPOS_JA, LOCAL_REPOS_ES, LOCAL_REPOS_PT } from './i18n.localRepos';
import { XMAS_THEME_RU, XMAS_THEME_ZH, XMAS_THEME_JA, XMAS_THEME_ES, XMAS_THEME_PT } from './i18n.xmasTheme';

// ─── Lightweight in-house i18n ────────────────────────────────────────────────
// No external dependency. `t(englishText)` returns the translation for the
// active language (ru / zh / ja / es / pt), falling back to the English source when
// a phrase isn't in the dictionary. `en` returns the English source unchanged.
// Keying the dictionary by the English source string keeps call sites readable
// (`{t('Start Natively')}`) and means untranslated phrases degrade gracefully to
// English instead of showing a raw key.
//
// Scope: key screens only (launcher home, settings menu, AI Providers, Audio,
// General). Abbreviations that read the same in every language — API, AI, STT,
// RAG, URL, JSON, etc. — are intentionally left untranslated.

export type Lang = 'en' | 'ru' | 'zh' | 'ja' | 'es' | 'pt';

const STORAGE_KEY = 'natively_lang';
const SUPPORTED_LANGS: Lang[] = ['en', 'ru', 'zh', 'ja', 'es', 'pt'];

// Each language named in itself, never passed through t(): a language picker
// must read the same in every interface language, or someone who switched to
// Russian by mistake has to find "English" spelled as «Английский».
export const LANG_NATIVE_NAMES: Record<Lang, string> = {
    en: 'English',
    ru: 'Русский',
    zh: '中文',
    ja: '日本語',
    es: 'Español',
    pt: 'Português (Brasil)',
};

function isSupportedLang(v: string | null): v is Lang {
    return v !== null && (SUPPORTED_LANGS as string[]).includes(v);
}

// English source string → translation. Each dictionary is a record keyed by the
// English source. The per-language GENERATED file (parallel-agent output) is
// spread first; the hand-authored entries below override any key collision.
// Missing keys in any non-English language silently fall back to the English
// source so the UI stays readable while translations fill in.
const RU: Record<string, string> = {
    ...RU_GENERATED,
    ...RU_GENERATED2,
    ...ONBOARDING_RU,
    ...DIRECT_ASSIST_RU,
    ...CREDENTIAL_STORES_RU,
    ...TRIAL_NOTICE_RU,
    ...ASSIST_RU,
    ...AMBIENT_CHAT_RU,
    ...STT_STATUS_RU,
    ...SCREENSHOT_SCREEN_RU,
    ...ACTIVE_WINDOW_SCREENSHOT_RU,
    ...SCREENSHOT_QUESTION_RU,
    ...ANSWER_LENGTH_RU,
    ...ANSWER_START_IN_VIEW_RU,
    ...OVERLAY_TEXT_SIZE_RU,
    ...COHERE_SPEECH_RU,
    ...KEY_RESEND_RU,
    ...KEY_ARRIVAL_RU,
    ...OWN_KEY_REFUSED_RU,
    ...PURCHASE_REASON_RU,
    ...FOUND_US_RU,
    ...LOCAL_REPOS_RU,
    ...XMAS_THEME_RU,
    // ── Settings sidebar / navigation ──
    'General': 'Основные',
    'AI Providers': 'AI-провайдеры',
    'Skills': 'Навыки',
    'Calendar': 'Календарь',
    'Audio': 'Звук',
    'Keybinds': 'Горячие клавиши',
    'Companion': 'Компаньон',
    'Intelligence': 'Интеллект',
    'Setup & Help': 'Настройка и помощь',
    'About': 'О программе',
    'Quit Natively': 'Выйти из Natively',
    'Close': 'Закрыть',
    'Settings': 'Настройки',
    'Language': 'Язык',
    'English': 'Английский',
    'Russian': 'Русский',
    'Interface language for Natively': 'Язык интерфейса Natively',

    // ── Launcher (home) ──
    'My Natively': 'Мой Natively',
    'Start Natively': 'Запустить Natively',
    'Detectable': 'Виден при захвате экрана',
    'Undetectable': 'Скрыт от захвата',
    'Today': 'Сегодня',
    'Search or ask anything...': 'Найти или спросить что угодно...',
    'Upcoming features': 'Скоро в приложении',
    'Link your calendar to': 'Подключите календарь, чтобы',
    'see upcoming events': 'видеть предстоящие события',
    'Connect calendar': 'Подключить календарь',

    // ── AI Providers ──
    'Pick a default model and connect the cloud, local, or custom providers you want available.':
        'Выберите модель по умолчанию и подключите нужные облачные, локальные или свои провайдеры.',
    'Active Model': 'Активная модель',
    'Applies to new chats instantly.': 'Применяется к новым чатам сразу.',
    'Cloud Providers': 'Облачные провайдеры',
    'Add API keys to unlock cloud AI models.': 'Добавьте API-ключи, чтобы разблокировать облачные AI-модели.',
    'Save': 'Сохранить',
    'Test Connection': 'Проверить соединение',
    'Fetch Models': 'Загрузить модели',
    'Saved': 'Сохранено',
    'Select model': 'Выберите модель',
    'Select Provider': 'Выберите провайдера',
    'Custom Providers': 'Свои провайдеры',
    'Add Provider': 'Добавить провайдера',
    'API Key': 'API-ключ',
    'Get Key': 'Получить ключ',
    'Saving...': 'Сохранение...',
    'Saved!': 'Сохранено!',
    'Remove API Key': 'Удалить API-ключ',
    'Testing...': 'Проверка...',
    'Connected': 'Подключено',
    'Error': 'Ошибка',
    'Fetching...': 'Загрузка...',
    'Model fetch error:': 'Ошибка загрузки моделей:',
    'Fast Response Mode': 'Режим быстрого ответа',
    'Routes responses through the fastest available provider (Codex fast mode model, Groq, or Natively). Turn off to use your selected model above.':
        'Направляет ответы через самый быстрый доступный провайдер (быстрый режим Codex, Groq или Natively). Выключите, чтобы использовать выбранную выше модель.',
    'Requires Groq, Natively API, or Codex CLI to be configured.':
        'Требуется настроенный Groq, Natively API или Codex CLI.',
    'No models available': 'Нет доступных моделей',
    'Use your ChatGPT Plus/Pro subscription as an AI provider — no API key needed.':
        'Используйте подписку ChatGPT Plus/Pro как AI-провайдера — API-ключ не нужен.',
    'ChatGPT Account': 'Аккаунт ChatGPT',
    'Sign in with ChatGPT': 'Войти через ChatGPT',
    'Local Models (Ollama)': 'Локальные модели (Ollama)',
    'Run open-source models locally.': 'Запускайте модели с открытым кодом локально.',
    'Ollama not detected': 'Ollama не обнаружен',
    'Add your own AI endpoints via cURL.': 'Добавьте свои AI-эндпоинты через cURL.',
    'No custom providers added yet.': 'Свои провайдеры пока не добавлены.',
    'Screen understanding': 'Понимание экрана',
    'Pick how Natively reads what is on your screen. All paths use the vision-capable AI provider directly; OCR is no longer used.':
        'Выберите, как Natively читает содержимое экрана. Все режимы используют vision-модель напрямую; OCR больше не используется.',
    'Vision first': 'Сначала vision',
    'Vision only': 'Только vision',
    'Private vision (local only)': 'Приватный vision (только локально)',
    'Technical interview direct vision': 'Прямой vision для тех. интервью',
    'Cloud provider data scopes': 'Область данных облачных провайдеров',
    'Control what data cloud AI providers can access. Disabled types are handled locally for privacy.':
        'Управляйте доступом облачных провайдеров к данным. Отключённые типы обрабатываются локально ради приватности.',

    // ── Sync (Phone Mirror) ──
    'Enable Phone Mirror': 'Включить зеркалирование телефона',
    'Browser Extension': 'Расширение браузера',
    'Phone Mirror runs on your local network. No traffic leaves this machine.':
        'Зеркалирование телефона работает в локальной сети. Трафик не покидает этот компьютер.',

    // ── Meeting interface (overlay) ──
    'Listening...': 'Слушаю...',
    'Ask anything on screen or conversation, or': 'Спросите что угодно об экране или разговоре, или',
    'for selective screenshot': 'для выборочного скриншота',
    'Screenshot attached': 'Скриншот прикреплён',

    // ── Intelligence ──
    'Long-term memory': 'Долговременная память',
    'Smart features': 'Умные функции',
    'Try it': 'Попробовать',

    // ── Meeting details (notes) ──
    'Summary': 'Резюме',
    'What changed': 'Что изменилось',
    'Decisions': 'Решения',
    'Action Items': 'Задачи',
    'Open Questions': 'Открытые вопросы',
    'Transcript': 'Транскрипт',
    'Risks / Blockers': 'Риски / Блокеры',
    'Follow-up draft': 'Черновик письма',
    'Follow-up email': 'Письмо по итогам встречи',
    'Follow-up Draft': 'Черновик письма',
    'Next Steps': 'Следующие шаги',
    'Coaching': 'Коучинг',
    'Connecting...': 'Подключение...',

    // ── Other settings tabs ──
    'Process Disguise': 'Маскировка процесса',
    'Keyboard shortcuts': 'Горячие клавиши',
    'Visible Calendars': 'Видимые календари',
    'No calendars': 'Нет календарей',
    'Theme': 'Тема',
    'Meeting Interface Style': 'Стиль интерфейса встречи',
    'Disguise Natively as another application to prevent detection during screen sharing.':
        'Маскирует Natively под другое приложение, чтобы избежать обнаружения при демонстрации экрана.',

    // ── About ──
    'About Natively': 'О программе Natively',
    'Designed to be invisible, intelligent, and trusted.': 'Создано быть незаметным, умным и надёжным.',
    // Version-free stem: the version is appended at the call site, so this key
    // survives every release instead of going stale (and orphaning itself) the
    // way "What's New in v2.8" / "What's New in 2.8" both did.
    "What's New in": 'Что нового в',
    'How Natively Works': 'Как работает Natively',
    'Privacy & Data': 'Приватность и данные',
    'Stealth & Control': 'Скрытность и контроль',
    'No Recording': 'Без записи',
    'Community': 'Сообщество',
    'Core Technology': 'Основные технологии',
    'Official Website': 'Официальный сайт',
    'Visit Website': 'Открыть сайт',
    'Telegram Community': 'Сообщество в Telegram',
    'Join Chat': 'Войти в чат',
    'LinkedIn Company Page': 'Страница компании в LinkedIn',
    'Follow Page': 'Подписаться',
    'Creator': 'Автор',
    'Star on GitHub': 'Звезда на GitHub',
    'Love Natively? Support us by starring the repo.': 'Нравится Natively? Поддержите нас звездой репозиторию.',
    'Report an Issue': 'Сообщить о проблеме',
    'Found a bug? Let us know so we can fix it.': 'Нашли баг? Сообщите нам, и мы исправим.',
    'Get in Touch': 'Связаться',
    'Open for professional collaborations and job offers.': 'Открыт для сотрудничества и предложений о работе.',
    'Contact Me': 'Написать мне',
    'Support Development': 'Поддержать разработку',
    'Natively is independent source-available software.': 'Natively — независимое ПО с открытым исходным кодом.',
    'Support Project': 'Поддержать проект',
    // Settings > About, the affiliate row (2026-10-14).
    'Affiliate Program': 'Партнёрская программа',
    'Recommend Natively and earn a commission on every sale.': 'Рекомендуйте Natively и получайте комиссию с каждой продажи.',
    'Affiliate': 'Партнёрам',
    // Settings > About, the Reviews section (2026-10-11).
    'Reviews': 'Отзывы',
    'Tell us how Natively is working for you.': 'Расскажите, как вам работается с Natively.',
    'Rate Natively': 'Оценить Natively',
    'A star rating and a few words, if you like.': 'Оценка в звёздах и, если хотите, пара слов.',
    'This install has already sent a review. Thank you.': 'С этой установки отзыв уже отправлен. Спасибо.',
    'Write a review': 'Написать отзыв',
    'Sent': 'Отправлено',
    'Enter your license key': 'Введите лицензионный ключ',
    'Help & Setup Guide': 'Помощь и настройка',
    'Help Guide': 'Руководство',
    'Want to skip the manual setup?': 'Хотите пропустить ручную настройку?',
    'Hardware & Engine Configurations': 'Оборудование и настройки движка',
    'API Keys & Testing': 'API-ключи и проверка',
    'Specific Provider Setup': 'Настройка конкретных провайдеров',
    'Quick Actions & Hotkeys': 'Быстрые действия и горячие клавиши',
    'Global System Shortcuts': 'Глобальные системные сочетания',
    'Microphone': 'Микрофон',
    'Microphone & Speaker Loopback Selection': 'Выбор микрофона и захвата звука динамиков',
    'Language & Regional Accents': 'Язык и региональные акценты',
    'Settings > Privacy > Microphone': 'Параметры > Конфиденциальность > Микрофон',
    'Natively can capture both what you say and what you hear globally. At the top of the Audio Settings, use the Dropdowns to explicitly select your hardware Input (e.g. your physical microphone) and Output capture (what the speakers play). By default, Natively uses the System Default, so audio routing automatically follows your OS preferences.':
        'Natively может захватывать и то, что вы говорите, и то, что вы слышите. В верхней части настроек звука в выпадающих списках явно выберите аппаратный вход (например, ваш микрофон) и захват вывода (то, что играют динамики). По умолчанию используется «Системный по умолчанию», поэтому маршрутизация звука следует настройкам ОС.',
    "The recommended backend for macOS 13.0+. Uses Apple's modern, highly optimized internal framework for 0-latency loopback speaker capture securely.":
        'Рекомендуемый бэкенд для macOS 13.0+. Использует современный оптимизированный фреймворк Apple для безопасного захвата звука динамиков с нулевой задержкой.',
    'Fallback engine for older hardware. Relies on internal device aggregation to trap output audio. Only use this if SCK repeatedly drops speaker packets.':
        'Запасной движок для старого оборудования. Использует агрегацию устройств для перехвата вывода. Используйте только если SCK постоянно теряет пакеты звука.',
    'Below the provider list, specify the Language you will be speaking (e.g., English). Most importantly, select your specific regional Accent / Region mapping (e.g., en-US vs en-GB vs en-IN) — STT backends use this to greatly improve transcription accuracy based on regional inflections.':
        'Под списком провайдеров укажите язык, на котором будете говорить (например, русский). Важнее всего — выберите конкретный регион/акцент (напр. en-US, en-GB, en-IN): STT-движки используют это, чтобы заметно повысить точность распознавания с учётом региональных особенностей речи.',
    'Required to capture what you say during meetings. Windows prompts the first time you start a meeting.':
        'Нужно для захвата вашей речи во время встреч. Windows запросит доступ при первом запуске встречи.',
    'Natively supports over 8 different Audio engines to transcribe what you hear and say. From the Audio tab in settings, use the overarching dropdown to switch the active engine.':
        'Natively поддерживает более 8 движков распознавания того, что вы слышите и говорите. На вкладке «Звук» переключайте активный движок через основной выпадающий список.',
    'We strongly recommend testing connections before jumping into a live meeting. The system shows successful pings or explicit errors if credits/permissions fail.':
        'Настоятельно рекомендуем проверить соединение перед реальной встречей. Система покажет успешный отклик или явную ошибку, если не хватает кредитов/прав.',

    // ── Audio ──
    'Speech Provider': 'Провайдер распознавания речи',
    'Choose the engine that transcribes audio to text.': 'Выберите движок, который переводит речь в текст.',
    'Privacy-first: runs 100% on your device': 'Приватно: работает на 100% на вашем устройстве',
    'Local Engine Configuration': 'Настройка локального движка',
    'Select the AI models you want to use for Speech-to-Text inference.':
        'Выберите AI-модели для распознавания речи (Speech-to-Text).',
    'Split Audio Channels': 'Разделять аудиоканалы',
    'Use different models for microphone and system audio':
        'Использовать разные модели для микрофона и системного звука',
    'Model Manager': 'Менеджер моделей',
    'Install': 'Установить',
    'Audio Configuration': 'Настройка звука',
    'Manage input and output devices.': 'Управление устройствами ввода и вывода.',
    'Select the primary language being spoken in the meeting.':
        'Выберите основной язык, на котором говорят на встрече.',
    'Test Sound': 'Проверить звук',

    // ── General settings ──
    'General settings': 'Основные настройки',
    'Customize how Natively works for you': 'Настройте Natively под себя',
    'Natively is currently detectable by screen-sharing.': 'Сейчас Natively виден при демонстрации экрана.',
    'Mouse Passthrough': 'Сквозные клики мыши',
    'Overlay stays visible but lets all mouse clicks pass through to the app beneath.':
        'Оверлей остаётся видимым, но все клики мыши проходят сквозь него в приложение под ним.',
    'Open Natively when you log in': 'Открывать Natively при входе в систему',
    'Natively will open automatically when you log in to your computer.':
        'Natively будет открываться автоматически при входе в систему.',
    'Natively will open automatically when you log in to your computer':
        'Natively будет открываться автоматически при входе в систему',
    'When enabled, live assistance works but transcripts, summaries, and history are discarded when the meeting ends':
        'Когда включено, живая помощь работает, но транскрипты, резюме и история удаляются по завершении встречи',
    'Do not save meetings': 'Не сохранять встречи',
    'Debug logging': 'Отладочное журналирование',
    'Usage statistics': 'Статистика использования',
    'Sends which features are used, how the app is set up, and errors. Never what you say, see or type.': 'Отправляет сведения о том, какие функции используются, как настроено приложение, и об ошибках. То, что вы говорите, видите или печатаете, не отправляется.',
    'Print detailed audio, STT, and pipeline diagnostics': 'Выводить подробную диагностику звука, STT и пайплайна',
    'Interviewer Transcript': 'Транскрипт интервьюера',
    'Show real-time transcription of the interviewer': 'Показывать транскрипцию интервьюера в реальном времени',
    'Auto Scroll': 'Автопрокрутка',
    'Automatically scroll to the latest message as new responses arrive':
        'Автоматически прокручивать к последнему сообщению при новых ответах',
};

// Chinese — ZH_GENERATED spread first, then hand-authored overrides on any collision.
const ZH: Record<string, string> = {
    ...ZH_GENERATED,
    ...ONBOARDING_ZH,
    ...DIRECT_ASSIST_ZH,
    ...CREDENTIAL_STORES_ZH,
    ...TRIAL_NOTICE_ZH,
    ...ASSIST_ZH,
    ...AMBIENT_CHAT_ZH,
    ...STT_STATUS_ZH,
    ...SCREENSHOT_SCREEN_ZH,
    ...ACTIVE_WINDOW_SCREENSHOT_ZH,
    ...SCREENSHOT_QUESTION_ZH,
    ...ANSWER_LENGTH_ZH,
    ...ANSWER_START_IN_VIEW_ZH,
    ...OVERLAY_TEXT_SIZE_ZH,
    ...COHERE_SPEECH_ZH,
    ...KEY_RESEND_ZH,
    ...KEY_ARRIVAL_ZH,
    ...OWN_KEY_REFUSED_ZH,
    ...PURCHASE_REASON_ZH,
    ...FOUND_US_ZH,
    ...LOCAL_REPOS_ZH,
    ...XMAS_THEME_ZH,
    'Language': '语言',
    'English': '英语',
    'Russian': '俄语',
    'Chinese': '中文',
    'Japanese': '日语',
    'Spanish': '西班牙语',
    'Interface language for Natively': 'Natively 界面语言',
    'Settings': '设置',
    'General': '通用',
    'Close': '关闭',
};

// Japanese — JA_GENERATED (parallel-agent output) spread first, then hand-authored
// overrides win on any key collision.
const JA: Record<string, string> = {
    ...JA_GENERATED,
    ...ONBOARDING_JA,
    ...DIRECT_ASSIST_JA,
    ...CREDENTIAL_STORES_JA,
    ...TRIAL_NOTICE_JA,
    ...ASSIST_JA,
    ...AMBIENT_CHAT_JA,
    ...STT_STATUS_JA,
    ...SCREENSHOT_SCREEN_JA,
    ...ACTIVE_WINDOW_SCREENSHOT_JA,
    ...SCREENSHOT_QUESTION_JA,
    ...ANSWER_LENGTH_JA,
    ...ANSWER_START_IN_VIEW_JA,
    ...OVERLAY_TEXT_SIZE_JA,
    ...COHERE_SPEECH_JA,
    ...KEY_RESEND_JA,
    ...KEY_ARRIVAL_JA,
    ...OWN_KEY_REFUSED_JA,
    ...PURCHASE_REASON_JA,
    ...FOUND_US_JA,
    ...LOCAL_REPOS_JA,
    ...XMAS_THEME_JA,
    'Language': '言語',
    'English': '英語',
    'Russian': 'ロシア語',
    'Chinese': '中国語',
    'Japanese': '日本語',
    'Spanish': 'スペイン語',
    'Interface language for Natively': 'Natively のインターフェース言語',
    'Settings': '設定',
    'General': '一般',
    'Close': '閉じる',
};

// Spanish — ES_GENERATED spread first, then hand-authored overrides on any collision.
const ES: Record<string, string> = {
    ...ES_GENERATED,
    ...ONBOARDING_ES,
    ...DIRECT_ASSIST_ES,
    ...CREDENTIAL_STORES_ES,
    ...TRIAL_NOTICE_ES,
    ...ASSIST_ES,
    ...AMBIENT_CHAT_ES,
    ...STT_STATUS_ES,
    ...SCREENSHOT_SCREEN_ES,
    ...ACTIVE_WINDOW_SCREENSHOT_ES,
    ...SCREENSHOT_QUESTION_ES,
    ...ANSWER_LENGTH_ES,
    ...ANSWER_START_IN_VIEW_ES,
    ...OVERLAY_TEXT_SIZE_ES,
    ...COHERE_SPEECH_ES,
    ...KEY_RESEND_ES,
    ...KEY_ARRIVAL_ES,
    ...OWN_KEY_REFUSED_ES,
    ...PURCHASE_REASON_ES,
    ...FOUND_US_ES,
    ...LOCAL_REPOS_ES,
    ...XMAS_THEME_ES,
    'Language': 'Idioma',
    'English': 'Inglés',
    'Russian': 'Ruso',
    'Chinese': 'Chino',
    'Japanese': 'Japonés',
    'Spanish': 'Español',
    'Interface language for Natively': 'Idioma de la interfaz de Natively',
    'Settings': 'Ajustes',
    'General': 'General',
    'Close': 'Cerrar',
};

// Brazilian Portuguese — PT_GENERATED spread first, then hand-authored overrides on any collision.
const PT: Record<string, string> = {
    ...PT_GENERATED,
    ...ONBOARDING_PT,
    ...DIRECT_ASSIST_PT,
    ...CREDENTIAL_STORES_PT,
    ...TRIAL_NOTICE_PT,
    ...ASSIST_PT,
    ...AMBIENT_CHAT_PT,
    ...STT_STATUS_PT,
    ...SCREENSHOT_SCREEN_PT,
    ...ACTIVE_WINDOW_SCREENSHOT_PT,
    ...SCREENSHOT_QUESTION_PT,
    ...ANSWER_LENGTH_PT,
    ...ANSWER_START_IN_VIEW_PT,
    ...OVERLAY_TEXT_SIZE_PT,
    ...COHERE_SPEECH_PT,
    ...KEY_RESEND_PT,
    ...KEY_ARRIVAL_PT,
    ...OWN_KEY_REFUSED_PT,
    ...PURCHASE_REASON_PT,
    ...FOUND_US_PT,
    ...LOCAL_REPOS_PT,
    ...XMAS_THEME_PT,
    'Language': 'Idioma',
    'English': 'Inglês',
    'Russian': 'Russo',
    'Chinese': 'Chinês',
    'Japanese': 'Japonês',
    'Spanish': 'Espanhol',
    'Portuguese': 'Português',
    'Interface language for Natively': 'Idioma da interface do Natively',
    'Settings': 'Configurações',
    'General': 'Geral',
    'Close': 'Fechar',
};

// Per-language dictionary lookup. `en` always returns the source string (no
// dictionary needed). Missing keys in any other language fall through to the
// English source so the UI stays readable while translations are in progress.
const DICT: Record<Exclude<Lang, 'en'>, Record<string, string>> = {
    ru: RU,
    zh: ZH,
    ja: JA,
    es: ES,
    pt: PT,
};

interface LanguageContextValue {
    lang: Lang;
    setLang: (l: Lang) => void;
    t: (text: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
    lang: 'en',
    setLang: () => {},
    t: (text: string) => text,
});

function readStoredLang(): Lang {
    try {
        const v = localStorage.getItem(STORAGE_KEY);
        return isSupportedLang(v) ? v : 'en';
    } catch {
        return 'en';
    }
}

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [lang, setLangState] = useState<Lang>(readStoredLang);

    const setLang = useCallback((l: Lang) => {
        setLangState(l);
        try { localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
    }, []);

    // Keep other windows (settings-popup, overlay) in sync — the `storage` event
    // fires in every OTHER same-partition renderer when one of them writes.
    useEffect(() => {
        const onStorage = (e: StorageEvent) => {
            if (e.key === STORAGE_KEY && isSupportedLang(e.newValue)) {
                setLangState(e.newValue);
            }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    const t = useCallback(
        (text: string) => (lang === 'en' ? text : (DICT[lang][text] ?? text)),
        [lang],
    );

    return (
        <LanguageContext.Provider value={{ lang, setLang, t }}>
            {children}
        </LanguageContext.Provider>
    );
};

export function useLanguage(): LanguageContextValue {
    return useContext(LanguageContext);
}

// Convenience hook: `const t = useT();` then `t('Save')`.
export function useT(): (text: string) => string {
    return useContext(LanguageContext).t;
}
