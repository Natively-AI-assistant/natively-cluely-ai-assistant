import type { SttReopen } from './sttReopen';

export type MeetingAudioChannel = 'mic' | 'system';

export interface MeetingAudioCounts {
  channel: MeetingAudioChannel;
  seconds_captured: number;
  seconds_with_sound: number;
  /** RMS of the loudest 100 ms, in whole dBFS. Absent when every sample was zero. */
  loudest_dbfs?: number;
  final_lines: number;
}

export interface MeetingAudioMeter {
  addPcm16(channel: string, buffer: Uint8Array, sampleRate: number): number;
  addFinalLine(channel: string): void;
  summary(): MeetingAudioCounts[];
}
export function createMeetingAudioMeter(options?: { frameMs?: number; soundRms?: number }): MeetingAudioMeter;

export type CaptureBackend = 'core_audio_tap' | 'screencapturekit' | 'wasapi_loopback' | 'chromium_fallback' | 'microphone' | 'unknown';
export function captureBackend(platform: string, state?: { channel?: string; backend?: string; chromium?: boolean }): CaptureBackend;

export function captureErrorFields(err: unknown): Record<string, unknown>;
export function sttReconnectReason(err: unknown, httpStatus?: number): 'rate_limit' | 'server_error' | 'timeout' | 'network' | 'closed' | 'other';

/** One capture, the same object for as long as it lives. `backend()` is the native module's own word for what captures. */
export interface CaptureHandle {
  backend(): string;
}

export interface MeetingAudioDeps {
  platform: string;
  emit: (name: string, properties: Record<string, unknown>) => void;
  fallback: { mic: string | null; system: string | null };
  ownSpeechServer: () => boolean;
  countDevices: () => Promise<{ inputs: number; outputs: number }>;
  now: () => number;
  defer: (fn: () => void) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
}

/** No method throws, and none returns anything. Outside a meeting they do nothing. */
export interface MeetingAudioRecorder {
  begin(options: { audioOff: boolean }): void;
  end(): void;
  audio(channel: MeetingAudioChannel, chunk: Buffer, sampleRate: number, heard: boolean, capture: CaptureHandle): void;
  finalLine(channel: MeetingAudioChannel): void;
  device(channel: MeetingAudioChannel, name: string | null | undefined): void;
  deviceChanged(which: 'input' | 'output'): void;
  captureOpened(channel: MeetingAudioChannel, capture: CaptureHandle): void;
  captureStopped(channel: MeetingAudioChannel, capture: CaptureHandle): void;
  capturesClosing(): void;
  captureFailed(channel: MeetingAudioChannel, err: unknown, capture?: CaptureHandle): void;
  permissionDenied(): void;
  sttBuilt(channel: MeetingAudioChannel, id: string, about?: { streaming?: boolean; noKey?: boolean }): void;
  sttStarted(channel: MeetingAudioChannel): void;
  sttStopped(channel: MeetingAudioChannel): void;
  sttConnected(channel: MeetingAudioChannel, reopen?: SttReopen | 'none'): void;
  sttRetry(channel: MeetingAudioChannel, err: unknown, httpStatus?: number): void;
  sttSwitched(channel: MeetingAudioChannel, change: { from: string; to: string; reason: string }): void;
}
export function createMeetingAudioRecorder(deps: MeetingAudioDeps): MeetingAudioRecorder;
