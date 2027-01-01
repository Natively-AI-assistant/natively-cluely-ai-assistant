import type { Lang } from './i18n.context';

type Tables = Record<Exclude<Lang, 'en'>, Record<string, string>>;

/** The dictionaries, fetched the first time a language other than English is shown. */
export function translations(fetchTables: () => Promise<{ TRANSLATIONS: Tables }>) {
    let tables: Tables | null = null;
    let loading: Promise<void> | null = null;
    const ready = (lang: Lang): boolean => lang === 'en' || tables !== null;
    return {
        ready,
        /** Never rejects: without its dictionary a language reads as English, and the next call tries again. */
        load(lang: Lang): Promise<void> {
            if (ready(lang)) return Promise.resolve();
            loading ??= fetchTables().then(
                (file) => { tables = file.TRANSLATIONS; },
                (err) => { console.error('[i18n] the translations could not be loaded', err); },
            ).finally(() => { loading = null; });
            return loading;
        },
        /** A phrase without a translation stays as it is, in English. */
        say: (lang: Lang, text: string): string => (lang === 'en' ? text : (tables?.[lang][text] ?? text)),
    };
}
