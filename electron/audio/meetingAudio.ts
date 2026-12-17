// Sends what a meeting says about its sound (meetingAudioCore.mjs, which says what
// that is and how it stays out of the audio path's way). One call per event, with
// its name written out, so the catalogue test can read what is sent.

import { telemetryService } from '../services/telemetry/TelemetryService';
import { createMeetingAudioRecorder, type MeetingAudioDeps, type MeetingAudioRecorder } from './meetingAudioCore.mjs';

function send(name: string, properties: Record<string, unknown>): void {
  switch (name) {
    case 'meeting_audio': return telemetryService.track({ name: 'meeting_audio', properties });
    case 'capture_started': return telemetryService.track({ name: 'capture_started', properties });
    case 'capture_stopped': return telemetryService.track({ name: 'capture_stopped', properties });
    case 'capture_failed': return telemetryService.track({ name: 'capture_failed', status: 'error', properties });
    case 'capture_fallback': return telemetryService.track({ name: 'capture_fallback', properties });
    case 'audio_devices_changed': return telemetryService.track({ name: 'audio_devices_changed', properties });
    case 'stt_connected': return telemetryService.track({ name: 'stt_connected', properties });
    case 'stt_reconnect': return telemetryService.track({ name: 'stt_reconnect', properties });
    case 'stt_failover': return telemetryService.track({ name: 'stt_failover', properties });
    case 'stt_no_text': return telemetryService.track({ name: 'stt_no_text', properties });
  }
}

/** The recorder of the app's meetings. The clock and the platform are given only by the tests. */
export function createMeetingAudio(
  deps: Pick<MeetingAudioDeps, 'fallback' | 'ownSpeechServer' | 'countDevices'> & Partial<MeetingAudioDeps>,
): MeetingAudioRecorder {
  return createMeetingAudioRecorder({
    platform: process.platform,
    emit: send,
    now: Date.now,
    defer: (fn) => { setImmediate(fn); },
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    },
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
    ...deps,
  });
}
