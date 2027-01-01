import { loadNativeModule } from './nativeModuleLoader';
import { filterSelectableDevices } from './audioDeviceSelection.mjs';

// NativeModule may be null if the Rust binary isn't built yet (new clone without `npm run build:native`).
// All methods below handle this gracefully by returning empty arrays.
const NativeModule: any = loadNativeModule();
const { getInputDevices, getOutputDevices } = NativeModule || {};

export interface AudioDevice {
    id: string;
    name: string;
}

export class AudioDevices {
    public static getInputDevices(): AudioDevice[] {
        if (!getInputDevices) {
            console.warn('[AudioDevices] Native functionality not available');
            return [];
        }
        try {
            // Natively's own system-audio tap is an aggregate device that cpal
            // enumerates as an INPUT while a meeting is capturing (private
            // aggregates are hidden from other processes, not from ours). Left
            // unfiltered it appears in the mic dropdown, gets persisted as
            // preferredInputDeviceId, and then breaks every later meeting —
            // the tap does not exist yet when the mic channel starts. Filtering
            // at this single choke point also keeps the I/O-conflict fallback,
            // the built-in-mic lookup and the last-resort candidate ladder in
            // main.ts from ever selecting it.
            return filterSelectableDevices(getInputDevices());
        } catch (e) {
            console.error('[AudioDevices] Failed to get input devices:', e);
            return [];
        }
    }

    public static getOutputDevices(): AudioDevice[] {
        if (!getOutputDevices) {
            console.warn('[AudioDevices] Native functionality not available');
            return [];
        }
        try {
            // Same leak on the output side: the tap aggregate is built with
            // main_sub_device/sub_device_list pointing at the real output UID,
            // so it reports output buffers and is admitted by
            // list_output_devices(). Probed while a tap was running, it
            // enumerated AHEAD of the real speaker.
            return filterSelectableDevices(getOutputDevices());
        } catch (e) {
            console.error('[AudioDevices] Failed to get output devices:', e);
            return [];
        }
    }

    /**
     * The same lists for a window that asks, made on a worker thread. macOS: every device
     * is asked, and one that is slow to answer held the app for 10 to 12 s each time
     * Settings opened. Windows: the first one after a start loads Windows' audio system and
     * held the whole app for 65-92 ms (both 2026-12-29). Whenever that fails: as above.
     */
    public static async list(
        kind: 'input' | 'output',
        platform: NodeJS.Platform = process.platform,
        native: { listDevices?: (outputs: boolean) => Promise<AudioDevice[]> } | null = NativeModule,
    ): Promise<AudioDevice[]> {
        if ((platform === 'darwin' || platform === 'win32') && typeof native?.listDevices === 'function') {
            try {
                return filterSelectableDevices(await native.listDevices(kind === 'output'));
            } catch (e) {
                console.warn(`[AudioDevices] The ${kind} list failed on the worker thread, asking again:`, e);
            }
        }
        return kind === 'output' ? AudioDevices.getOutputDevices() : AudioDevices.getInputDevices();
    }
}
