import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { useT } from '../../i18n';
import { contextUnlocked } from '../../lib/helpSetupStatus.mjs';
import type { ReferenceFolderResult, ReferenceFolderStatus } from '../../types/referenceFolder';

const STATE_LABELS: Record<ReferenceFolderStatus['state'], string> = {
    indexing: 'Indexing files…',
    ready: 'Up to date',
    unavailable: 'Folder unavailable. Indexed files may be out of date.',
    paused: 'Folder indexing paused',
};

interface ReferenceFolderControlProps {
    modeId: string;
    canSync: boolean;
    onDisconnected?: (modeId: string) => void;
}

/** The folder controls can also sit beside the mode's manual reference uploads. */
export function ReferenceFolderControl(props: ReferenceFolderControlProps) {
    return <ModeReferenceFolderControl key={props.modeId} {...props} />;
}

function ModeReferenceFolderControl({ modeId, canSync, onDisconnected }: ReferenceFolderControlProps) {
    const t = useT();
    const [status, setStatus] = useState<ReferenceFolderStatus | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    const updateCount = useRef(0);
    const api = window.electronAPI;

    useEffect(() => {
        let mounted = true;
        const requestCount = updateCount.current;
        const unsubscribe = api?.onModeReferenceFolderStatus?.((event) => {
            if (event.modeId !== modeId) return;
            updateCount.current += 1;
            setStatus(event.status);
        });
        api?.modesGetReferenceFolder?.(modeId).then((result) => {
            if (!mounted || requestCount !== updateCount.current) return;
            if (result.success) setStatus(result.status ?? null);
            else setError(result.error ?? 'Could not load the watched folder.');
        }).catch(() => {
            if (mounted && requestCount === updateCount.current) setError('Could not load the watched folder.');
        }).finally(() => {
            if (mounted) setLoading(false);
        });
        return () => {
            mounted = false;
            unsubscribe?.();
        };
    }, [api, modeId]);

    const run = async (action: (id: string) => Promise<ReferenceFolderResult>, disconnecting = false) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        const requestCount = updateCount.current;
        try {
            const result = await action(modeId);
            if (result.cancelled) return;
            if (!result.success) {
                setError(result.error ?? 'Could not update the watched folder.');
            } else if (disconnecting && requestCount === updateCount.current) {
                updateCount.current += 1;
                setStatus(null);
                onDisconnected?.(modeId);
            } else if (result.status !== undefined && requestCount === updateCount.current) {
                setStatus(result.status);
            }
        } catch {
            setError('Could not update the watched folder.');
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    };

    if (!api?.modesGetReferenceFolder) return null;
    if (loading) return <p className="aip-muted text-xs" role="status">{t('Checking…')}</p>;

    return (
        <div className="space-y-2" aria-busy={busy}>
            {status && (
                <>
                    <p className="aip-text break-all text-xs">{status.path}</p>
                    <div className="aip-muted flex flex-wrap gap-x-3 gap-y-1 text-xs" role="status">
                        <span>{t(status.state === 'ready' && status.failedCount > 0 ? 'Some files could not be indexed' : STATE_LABELS[status.state])}</span>
                        <span>{status.indexedCount.toLocaleString()} {t('indexed')}</span>
                        {status.failedCount > 0 && <span>{status.failedCount.toLocaleString()} {t('could not be indexed')}</span>}
                        {status.lastSyncedAt && (
                            <span>
                                {t('Last successful refresh')} <time dateTime={status.lastSyncedAt}>{new Date(status.lastSyncedAt).toLocaleString()}</time>
                            </span>
                        )}
                    </div>
                </>
            )}
            <div className="flex flex-wrap gap-2">
                {canSync && (
                    <button
                        className="aip-btn"
                        type="button"
                        disabled={busy || status?.state === 'indexing'}
                        onClick={() => void run(status ? api.modesRefreshReferenceFolder : api.modesChooseReferenceFolder)}
                    >
                        {t(status ? 'Refresh now' : 'Add watched folder')}
                    </button>
                )}
                {status && (
                    <button
                        className="aip-btn"
                        type="button"
                        disabled={busy}
                        onClick={() => void run(api.modesDisconnectReferenceFolder, true)}
                    >
                        {t('Disconnect folder')}
                    </button>
                )}
            </div>
            {error && <p className="aip-danger-fg text-xs" role="alert">{t(error)}</p>}
        </div>
    );
}

type Mode = Awaited<ReturnType<typeof window.electronAPI.modesGetAll>>[number];

interface ModeOptions {
    canSync: boolean;
    modes: Mode[];
    error: boolean;
}

export function ReferenceFoldersSettings() {
    const t = useT();
    const selectId = useId();
    const [options, setOptions] = useState<ModeOptions | null>(null);
    const [selectedModeId, setSelectedModeId] = useState('');
    const revision = useRef(0);
    const forgetFolder = useCallback((modeId: string) => {
        revision.current += 1;
        setOptions((current) => current && !current.canSync
            ? { ...current, modes: current.modes.filter((mode) => mode.id !== modeId) }
            : current);
    }, []);

    useEffect(() => {
        const api = window.electronAPI;
        if (!api?.modesGetReferenceFolder) return;
        const load = async () => {
            const request = ++revision.current;
            const [license, trial] = await Promise.all([
                api.licenseGetDetails?.().catch(() => ({ isPremium: false })),
                api.getLocalTrial?.().catch(() => ({ hasToken: false })),
            ]);
            if (request !== revision.current) return;
            const canSync = !!contextUnlocked(license, trial);
            setOptions((current) => current?.canSync === canSync ? current : null);
            try {
                const customModes = (await api.modesGetAll()).filter((mode) => mode.isBuiltin === false);
                if (request !== revision.current) return;
                const modes = canSync ? customModes : (await Promise.all(customModes.map(async (mode) => {
                    const folder = await api.modesGetReferenceFolder(mode.id).catch(() => null);
                    return folder?.success && folder.status ? mode : null;
                }))).filter((mode): mode is Mode => mode !== null);
                if (request === revision.current) setOptions({ canSync, modes, error: false });
            } catch {
                if (request === revision.current) setOptions({ canSync, modes: [], error: true });
            }
        };

        void load();
        window.addEventListener('focus', load);
        const offLicense = api.onLicenseStatusChanged?.(load);
        const offTrialStart = api.onTrialStarted?.(load);
        const offTrialEnd = api.onTrialEnded?.(load);
        const offFolderStatus = api.onModeReferenceFolderStatus?.(({ modeId, status }) => {
            if (status === null) {
                forgetFolder(modeId);
                void load();
            }
        });
        return () => {
            revision.current += 1;
            window.removeEventListener('focus', load);
            offLicense?.();
            offTrialStart?.();
            offTrialEnd?.();
            offFolderStatus?.();
        };
    }, [forgetFolder]);

    if (!options || (!options.canSync && !options.modes.length)) return null;
    const { canSync, modes, error } = options;
    const modeId = (modes.find((mode) => mode.id === selectedModeId) ?? modes.find((mode) => mode.isActive) ?? modes[0])?.id ?? '';

    return (
        <section className="aip-card aip-provider" aria-label={t('Watched reference folders')}>
            <div className="aip-provider-head">
                <FolderOpen size={16} aria-hidden="true" className="aip-muted shrink-0" />
                <h4 className="aip-card-title">{t('Watched reference folders')}</h4>
            </div>
            {error ? (
                <p className="aip-danger-fg text-xs" role="alert">{t('Could not load modes.')}</p>
            ) : modes.length ? (
                <>
                    <p className="aip-muted text-xs">
                        {canSync
                            ? t('Folder files are indexed automatically. Your retrieval and answer settings apply, so hosted providers may receive document text.')
                            : t('Folder indexing is paused. Disconnect a folder to remove its indexed references.')}
                    </p>
                    <div className="space-y-1">
                        <label htmlFor={selectId} className="aip-muted text-xs">{t('Mode')}</label>
                        <select
                            id={selectId}
                            className="aip-select-trigger max-w-xs"
                            value={modeId}
                            onChange={(event) => setSelectedModeId(event.target.value)}
                        >
                            {modes.map((mode) => <option key={mode.id} value={mode.id}>{mode.name}</option>)}
                        </select>
                    </div>
                    {modeId && <ReferenceFolderControl modeId={modeId} canSync={canSync} onDisconnected={forgetFolder} />}
                </>
            ) : (
                <p className="aip-muted text-xs">{t('Create a custom mode in Modes Manager to add a watched folder.')}</p>
            )}
        </section>
    );
}
