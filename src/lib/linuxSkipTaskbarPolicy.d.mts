export declare const NET_WM_STATE_ADD: 1;
export declare const NET_WM_SOURCE_APPLICATION: 1;
export declare const SKIP_TASKBAR_ATOM_NAMES: string[];
export declare function wantsLinuxX11SkipTaskbar(platform: string, backend: 'x11' | 'wayland' | null): boolean;
export declare function skipTaskbarMessageData(skipTaskbarAtom: number, skipPagerAtom: number): number[];
