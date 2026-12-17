// When microphone and system audio are captured by Chromium in a hidden window
// instead of the native module.
//
// Windows: whenever the native module did not load (missing VC++ runtime,
// antivirus quarantine, wrong architecture). Before this both channels were
// dead: the meeting started with a "Native audio engine unavailable" banner
// and no transcript. Interview Coder captures on Windows exactly this way
// (getUserMedia + getDisplayMedia with loopback audio).
// macOS: never in a shipped build: the native tap and ScreenCaptureKit paths
// stay the only ones there. A development build can force it with
// NATIVELY_FORCE_RENDERER_AUDIO=1 to exercise the fallback on a Mac (Chromium's
// loopback uses the Core Audio tap there from macOS 14.2).

export interface FallbackPolicyInput {
  platform: NodeJS.Platform;
  /** The native capture class this wrapper would use exists. */
  nativeAvailable: boolean;
  isPackaged: boolean;
  forceEnv: string | undefined;
}

/** Why Chromium captures: the native module did not load, or a developer asked for it. */
export type RendererCaptureFallbackReason = 'native_module_missing' | 'forced';

/** Why this capture goes to Chromium, or null when the native module keeps it. */
export function rendererCaptureFallbackReason(input: FallbackPolicyInput): RendererCaptureFallbackReason | null {
  switch (input.platform) {
    case 'win32':
      return input.nativeAvailable ? null : 'native_module_missing';
    case 'darwin':
      if (input.isPackaged || input.forceEnv !== '1') return null;
      return input.nativeAvailable ? 'forced' : 'native_module_missing';
    default:
      return null;
  }
}

export function useRendererCaptureFallback(input: FallbackPolicyInput): boolean {
  return rendererCaptureFallbackReason(input) !== null;
}

/** The policy for this process. Electron's app is read lazily: tests load this file under plain Node. */
export function rendererCaptureFallbackHere(nativeAvailable: boolean): RendererCaptureFallbackReason | null {
  let isPackaged = true;
  try {
    isPackaged = (require('electron') as typeof import('electron')).app?.isPackaged ?? true;
  } catch {
    /* not running inside Electron */
  }
  return rendererCaptureFallbackReason({
    platform: process.platform,
    nativeAvailable,
    isPackaged,
    forceEnv: process.env.NATIVELY_FORCE_RENDERER_AUDIO,
  });
}

export function rendererCaptureFallbackActive(nativeAvailable: boolean): boolean {
  return rendererCaptureFallbackHere(nativeAvailable) !== null;
}
