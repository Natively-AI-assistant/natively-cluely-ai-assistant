export type PermissionKind = 'microphone' | 'screen' | 'accessibility';
export type PermissionState = 'granted' | 'denied' | 'not_determined' | 'restricted' | 'not_applicable' | 'unknown';
export type PermissionCheckReason = 'launch' | 'focus' | 'meeting_start' | 'request';

/** The parts of Electron's systemPreferences the snapshot reads. */
export interface PermissionApi {
  getMediaAccessStatus?(kind: 'microphone' | 'screen'): string;
  isTrustedAccessibilityClient?(prompt: boolean): boolean;
}

export const PERMISSION_KINDS: readonly PermissionKind[];
export const PERMISSION_STATES: readonly PermissionState[];
export const FOCUS_GAP_MS: number;

export function mediaState(raw: unknown): PermissionState;
export function permissionSnapshot(platform: string, api: PermissionApi | null | undefined): Array<{ kind: PermissionKind; state: PermissionState }>;
export function isDenial(state: PermissionState): boolean;
export function permissionStateProps(p: { kind: PermissionKind; state: PermissionState }): { kind: PermissionKind; state: PermissionState; expected?: true };
export function createPermissionWatcher(deps: {
  platform: string;
  api: PermissionApi | null | undefined;
  emit: (properties: { kind: PermissionKind; state: PermissionState; expected?: true }) => void;
  now?: () => number;
  focusGapMs?: number;
}): { check(reason: PermissionCheckReason): number };
