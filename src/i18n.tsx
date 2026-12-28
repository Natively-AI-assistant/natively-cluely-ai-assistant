import React, { useEffect, useRef, useState, useCallback } from 'react';
import { LanguageContext, type Lang } from './i18n.context';
import { translations } from './i18n.load';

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

export { useLanguage, useT, type Lang } from './i18n.context';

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

// The dictionaries are in i18n.tables.ts, loaded by the first window that is not in English.
const words = translations(() => import('./i18n.tables'));

function readStoredLang(): Lang {
    try {
        const v = localStorage.getItem(STORAGE_KEY);
        return isSupportedLang(v) ? v : 'en';
    } catch {
        return 'en';
    }
}

/** Before the first render, so that a translated window never starts in English. */
export const loadStoredLanguage = (): Promise<void> => words.load(readStoredLang());

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [lang, setLangState] = useState<Lang>(readStoredLang);

    // A language is shown once its dictionary is there, a few milliseconds after the first switch
    // away from English; a second switch in between wins.
    const wanted = useRef(lang);
    const show = useCallback((l: Lang) => {
        wanted.current = l;
        if (words.ready(l)) setLangState(l);
        else void words.load(l).then(() => { if (wanted.current === l) setLangState(l); });
    }, []);

    const setLang = useCallback((l: Lang) => {
        show(l);
        try { localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
    }, [show]);

    // Keep other windows (settings-popup, overlay) in sync — the `storage` event
    // fires in every OTHER same-partition renderer when one of them writes.
    useEffect(() => {
        const onStorage = (e: StorageEvent) => {
            if (e.key === STORAGE_KEY && isSupportedLang(e.newValue)) {
                show(e.newValue);
            }
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, [show]);

    const t = useCallback(
        (text: string) => words.say(lang, text),
        [lang],
    );

    return (
        <LanguageContext.Provider value={{ lang, setLang, t }}>
            {children}
        </LanguageContext.Provider>
    );
};
