type Props = Record<string, unknown>;
type Get = (name: string) => unknown;
type Installed = Array<{ id: string; sizeMb?: number }>;

export const SETTINGS_SENT: Readonly<Record<string, readonly [string, 'flag' | 'number' | readonly string[]]>>;
export const SETTINGS_NOT_SENT: Readonly<Record<string, string>>;
export const DATA_SCOPES: readonly string[];
export const SAVED_KEYS: Readonly<Record<string, string>>;
export const OLLAMA_LIBRARY: readonly string[];
export const SETUP_EVENTS: readonly string[];
export const MAX_CHANGES: number;

export const MEETING_FIELDS: readonly string[];
export function settingsShare(props: Props, event: 'app_settings' | 'meeting_settings'): Props;
export function settingsProps(get: Get, flags?: { flagsOn?: string[]; flagsOff?: string[] }): Props;
export function savedKeys(credentials: unknown): string[];
export function modelWord(provider: unknown, model: unknown): string | undefined;
export function ollamaModelWord(name: unknown): string | undefined;
export function ollamaDetails(row: unknown, running?: unknown, here?: boolean): Props;
export function aiProps(input: {
  provider?: string; model?: string; fastProvider?: string; fastModel?: string;
  credentials?: unknown; settings?: Get; ollama?: unknown; ollamaRunning?: unknown; ollamaHere?: boolean;
}): Props;
export function speechProps(input: {
  provider: string; model?: string; language?: string; settings?: Get;
  catalogueIds?: string[]; sizes?: Record<string, number>; installed?: Installed; precision?: string;
  sharedByDefault?: readonly string[]; sharedAlways?: readonly string[];
}): Props;
export function fileKinds(names: string[] | undefined): string[];
export function searchProps(input: {
  settings?: Get; active?: { provider?: string; model?: string; dimensions?: number };
  embedCatalogue?: unknown[]; rerankCatalogue?: unknown[]; installed?: Installed;
  library?: { files?: number; totalBytes?: number; largestBytes?: number; names?: string[]; modes?: number; ownModes?: number };
}): Props;
export function gpuList(devices: unknown): string[];
export function deviceProps(input: {
  memory?: { ram_free_gb?: number; pagefile_free_gb?: number }; gpu?: unknown; gpuStatus?: unknown; gpuOff?: boolean;
  displays?: unknown[]; onBattery?: boolean; translated?: boolean; diskFree?: number; electron?: string; locale?: string; install?: string;
}): Props;
export function installPlace(exePath: string, platform: NodeJS.Platform): string;
export function changedFields(before: Props, after: Props): string[];
export function createSetupReporter(deps: { emit: (name: string, props: Props) => void }): {
  tell(name: string, props: Props | null | undefined): boolean;
  reset(): void;
};
