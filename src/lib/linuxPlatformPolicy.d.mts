export function supportsScreenShareProtection(platform: string | undefined | null): boolean;
export function supportsHideAppIcon(platform: string | undefined | null): boolean;
export function supportsProcessDisguise(platform: string | undefined | null): boolean;
export function effectiveUndetectable(platform: string | undefined | null, requested: boolean, linuxArmed?: boolean): boolean;
export function overlayAuxInline(
  platform: string | undefined | null,
  env: { XDG_SESSION_TYPE?: string; WAYLAND_DISPLAY?: string } | undefined | null,
  ozonePlatform?: string,
): boolean;
export function resolveLinuxDisplayBackend(
  platform: string | undefined | null,
  ozoneSwitch: string | undefined | null,
  env: { WAYLAND_DISPLAY?: string; DISPLAY?: string } | undefined | null,
): 'x11' | 'wayland' | null;
