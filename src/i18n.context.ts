import { createContext, useContext } from 'react';

/**
 * The language context without the dictionaries. The small overlay windows (the
 * pill, the resize toggle, settings, model selector) reach useT through the
 * guide's hooks but mount no LanguageProvider, so they always read the English
 * default below. Importing it from i18n.tsx gave each of them a 680 kB chunk of
 * translations nothing there can use (2026-12-24). Everything else keeps
 * importing from './i18n', which re-exports these.
 */
export type Lang = 'en' | 'ru' | 'zh' | 'ja' | 'es' | 'pt';

export interface LanguageContextValue {
    lang: Lang;
    setLang: (l: Lang) => void;
    t: (text: string) => string;
}

export const LanguageContext = createContext<LanguageContextValue>({
    lang: 'en',
    setLang: () => {},
    t: (text: string) => text,
});

export function useLanguage(): LanguageContextValue {
    return useContext(LanguageContext);
}

// Convenience hook: `const t = useT();` then `t('Save')`.
export function useT(): (text: string) => string {
    return useContext(LanguageContext).t;
}
