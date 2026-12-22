/**
 * ModesSettings — public stub
 *
 * The implementation lives in the private premium/ submodule.
 * This file re-exports it via the premium loader so that callers
 * in src/ never need to know where the real code lives.
 *
 * In a source-available build (no premium/ folder), the premium loader
 * has no Modes Manager, so this shows ModesCoreGate: the Modes paywall,
 * pointing to the official build on heynatively.com.
 */
import type { ComponentType } from 'react';
import { ModesSettings as PremiumModesSettings, MODES_SETTINGS_AVAILABLE } from '../../premium';
import { ModesCoreGate } from './ModesCoreGate';

// Typed like the loader's export: callers pass the premium panel's props, which the gate ignores.
const ModesSettings: ComponentType<any> = MODES_SETTINGS_AVAILABLE ? PremiumModesSettings : ModesCoreGate;

export default ModesSettings;
