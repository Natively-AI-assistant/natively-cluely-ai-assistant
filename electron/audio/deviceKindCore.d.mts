export type DeviceKind = 'builtin' | 'usb' | 'bluetooth' | 'virtual' | 'unknown';
export function deviceKind(platform: string, deviceName: unknown): DeviceKind;
