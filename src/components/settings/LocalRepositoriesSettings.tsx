import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, FolderGit2, X } from 'lucide-react';
import { useT } from '../../i18n';
import type { LocalReposChange, LocalReposProblem, LocalReposView } from '../../types/electron';
import { AipSwitch } from './AIProvidersSettings';

/**
 * Local Git folders: which checkouts the active mode's answers may read, and
 * which AI providers may be sent the matching code.
 *
 * Both lists start empty. The provider list shows only once there is a folder,
 * because until then there is nothing to send.
 */

const PROBLEMS: Record<LocalReposProblem, string> = {
    no_git: 'Git was not found on this computer, so these folders cannot be searched. Install Git, then open this page again.',
    not_git: '{folder} is not a Git checkout.',
    not_trusted: 'Git does not trust {folder} because another user owns it.',
    too_many: '{folder} was not added. A mode can have up to {max} folders.',
    undetectable: 'Turn off Undetectable to pick folders. The folder dialog would show in a screen share.',
    not_saved: 'This change could not be saved. Try again.',
    mode_changed: 'The active mode changed, so nothing was saved. Check the list and try again.',
};

const GOOD_TO_KNOW = [
    'Direct Assist, chat on your phone and questions about past meetings or a screenshot do not read these folders. The Speak button does so only for a short follow-up.',
    'With Reference files off for AI providers, only a model on this computer gets the code.',
    'An answer that names or quotes this code, or is to a question about it ("our code", "which file"), is shown on your screen, on your phone if you mirror it there, and in the saved meeting. Notes, exports and other AI providers get only a note in its place. Other answers are kept as usual, even when they retell the code in ordinary words.',
    'A question that is not in English may first go to one of your AI providers, without any code, to be put into English for the search.',
    'Before it answers, the provider you allowed can get the names and first comments of up to 80 files that share words with the question, whatever its language. It picks the ones that fit, and may find that none does.',
];

const Warning: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="aip-inline-warn flex items-start gap-2" role="status">
        <AlertCircle size={12} strokeWidth={1.75} className="shrink-0 mt-0.5" aria-hidden="true" />
        <span className="min-w-0">{children}</span>
    </div>
);

export const LocalRepositoriesSettings: React.FC = () => {
    const t = useT();
    const titleId = useId();
    const [view, setView] = useState<LocalReposView | null>(null);
    const [problems, setProblems] = useState<LocalReposChange['problems']>([]);
    const [failed, setFailed] = useState(false);
    /** Changes are made one after the other: a click during a save is not lost. */
    const queue = useRef<Promise<void> | undefined>(undefined);
    const addButton = useRef<HTMLButtonElement>(null);
    const title = useRef<HTMLHeadingElement>(null);
    const removed = useRef(false);

    const load = useCallback(async () => {
        try {
            setView(await window.electronAPI.localReposGet());
            setFailed(false);
        } catch {
            setFailed(true);
        }
    }, []);

    useEffect(() => {
        void load();
        // The active mode owns the list and the selected model is marked in it; both can change in another window.
        const offMode = window.electronAPI.onModeChanged?.(() => { setProblems([]); void load(); });
        const offModel = window.electronAPI.onModelChanged?.(() => { void load(); });
        return () => { offMode?.(); offModel?.(); };
    }, [load]);

    useEffect(() => {
        // A Remove button goes away with its row, and the keyboard would start over from the top. Here and not at the
        // click: with a full list Add folders is off until the shorter one is drawn.
        if (removed.current) (addButton.current?.disabled ? title.current : addButton.current)?.focus();
        removed.current = false;
    }, [view]);

    const change = (request: () => Promise<LocalReposChange>, removes = false) => {
        queue.current = (queue.current ?? Promise.resolve()).then(async () => {
            try {
                const result = await request();
                removed.current = removes;
                setView(result.view);
                setProblems(result.problems);
            } catch {
                setProblems([{ folder: '', problem: 'not_saved' }]);
            }
        });
    };

    if (failed && !view) {
        return (
            <div className="aip-card p-3 flex items-center gap-2" role="status">
                <AlertCircle size={13} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                <span className="aip-muted text-xs flex-1">{t('The local Git folders could not be loaded.')}</span>
                <button type="button" className="aip-btn" data-size="sm" onClick={() => { void load(); }}>{t('Try again')}</button>
            </div>
        );
    }
    if (!view) return null;

    const { folders, providers } = view;
    const current = providers.find((p) => p.current);
    const say = (problem: LocalReposProblem, folder = '') => t(PROBLEMS[problem]).replace('{folder}', folder).replace('{max}', String(view.max));

    return (
        <section className="aip-card p-5 space-y-4" aria-labelledby={titleId}>
            <div className="flex items-start justify-between gap-4 flex-wrap sm:flex-nowrap">
                <div className="min-w-0 flex-1">
                    <h4 id={titleId} ref={title} tabIndex={-1} className="mb-0 aip-row-title outline-none">{t('Local Git folders')}</h4>
                    <p className="text-xs aip-muted mt-0.5">
                        {t('In the {mode} mode, What to Answer and typed chat can read the committed files in these folders. The search runs on this computer, and with many large folders an answer waits for it a few seconds.').replace('{mode}', view.mode)}
                    </p>
                </div>
                <button
                    ref={addButton}
                    type="button"
                    className="aip-btn shrink-0"
                    disabled={!view.gitFound || folders.length >= view.max}
                    onClick={() => change(() => window.electronAPI.localReposAdd(view.modeKey))}
                >
                    {t('Add folders')}
                </button>
            </div>

            {!view.gitFound && <Warning>{say('no_git')}</Warning>}
            {problems.map(({ folder, problem }, i) => <Warning key={`${problem}:${folder}:${i}`}>{say(problem, folder)}</Warning>)}

            {folders.length > 0 && (
                <ul className="space-y-1.5">
                    {folders.map((folder) => (
                        <li key={folder.path} className="flex items-center gap-3">
                            <FolderGit2 size={14} strokeWidth={1.75} className="shrink-0 aip-muted" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate text-xs text-[var(--aip-primary)]" title={folder.path}>
                                {folder.name} <span className="aip-muted">{folder.path}</span>
                            </span>
                            {folder.missing && <span className="shrink-0 text-xs text-[var(--aip-primary)]">{t('not found, so it is not searched')}</span>}
                            <button
                                type="button"
                                className="aip-btn shrink-0"
                                data-size="sm"
                                data-variant="danger-ghost"
                                aria-label={t('Remove {name}').replace('{name}', folder.name)}
                                title={t('Remove {name}').replace('{name}', folder.name)}
                                onClick={() => change(() => window.electronAPI.localReposRemove(view.modeKey, folder.path), true)}
                            >
                                <X size={12} strokeWidth={1.75} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            {folders.length > 0 && (
                <div className="pt-4 border-t border-[var(--aip-divider)] space-y-2.5">
                    <div>
                        <h5 className="text-xs font-medium text-[var(--aip-primary)]">{t('Who may be sent the matching code')}</h5>
                        <p className="text-xs aip-muted mt-0.5">
                            {t('Every provider is off until you turn it on. One that is off never gets this code, not even as a fallback. This choice applies to every mode.')}
                        </p>
                    </div>
                    {providers.map((p) => (
                        <div key={p.key} className="flex items-center justify-between gap-3 text-xs">
                            <span className="min-w-0 truncate text-[var(--aip-primary)]">
                                {p.name}{p.current && <span className="aip-muted"> · {t('your current model')}</span>}
                            </span>
                            <AipSwitch
                                checked={p.allowed}
                                label={t('Allow {name} to be sent this code').replace('{name}', p.name)}
                                onChange={(allowed) => change(() => window.electronAPI.localReposSetProvider(p.key, allowed))}
                            />
                        </div>
                    ))}
                    {providers.length === 0 && <Warning>{t('No AI provider is connected yet. Add one in AI Providers, then choose here.')}</Warning>}
                    {current && !current.allowed && (
                        <Warning>{t('{name} answers with your current model and is off here, so its answers do not use these folders.').replace('{name}', current.name)}</Warning>
                    )}
                    <ul className="text-xs aip-muted space-y-1">
                        {GOOD_TO_KNOW.map((text) => <li key={text}>{t(text)}</li>)}
                    </ul>
                </div>
            )}
        </section>
    );
};

export default LocalRepositoriesSettings;
