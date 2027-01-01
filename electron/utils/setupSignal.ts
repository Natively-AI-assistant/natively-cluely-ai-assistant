/**
 * "The setup may have changed": SettingsManager and CredentialsManager say it
 * after every write, and the setup events (services/telemetry/setupSnapshot.ts)
 * look again a little later. On globalThis, because both managers are inlined
 * into many bundles. Without a listener it does nothing. Never throws.
 */
const KEY = '__nativelySetupChangedV1__';

export function tellSetupChanged(): void {
  try { (globalThis as unknown as Record<string, (() => void) | undefined>)[KEY]?.(); } catch { /* never into a save */ }
}

export function onSetupChanged(fn: (() => void) | undefined): void {
  (globalThis as unknown as Record<string, (() => void) | undefined>)[KEY] = fn;
}
