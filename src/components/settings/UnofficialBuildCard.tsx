// A build from the public repository alone (no premium/ submodule): no Pro
// feature can be activated in it, whatever licence or plan is entered, because
// the code that serves them is not there. Settings says so where Pro is bought
// or needed (Plans & Billing, Connectors) and points to the official build.
// Drawn like the Connectors Pro card it stands in for.

import React from 'react';
import { Lock } from 'lucide-react';
import { useT } from '../../i18n';
import { LiquidGlassButton } from '../../ui-components/LiquidGlassButton';
import { SETTINGS_CARD } from './SettingsRow';
import { LAVENDER_PILL, Tile } from './connectors/parts';
import { openOfficialBuild } from '../../lib/officialBuild';

export const UnofficialBuildCard: React.FC<{ className?: string; surface: string }> = ({ className = '', surface }) => {
    const t = useT();
    return (
        <div className={`${SETTINGS_CARD} ${className} flex items-center gap-4 px-4 py-3`} data-unofficial-build-card>
            <Tile><Lock size={18} className="text-text-secondary" /></Tile>
            <span className="min-w-0 flex-1">
                <span className="block settings-title text-text-primary">{t('This is an unofficial build')}</span>
                <span className="mt-0.5 block text-xs text-text-secondary">
                    {t("Pro features can't be activated in it. To use them, download the official build at heynatively.com.")}
                </span>
            </span>
            <LiquidGlassButton variant="lavender" className={LAVENDER_PILL} onClick={() => openOfficialBuild(surface)}>
                {t('Download')}
            </LiquidGlassButton>
        </div>
    );
};
