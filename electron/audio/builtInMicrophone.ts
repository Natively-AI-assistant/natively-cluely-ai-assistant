/**
 * Is this the computer's own microphone? By name: cpal gives no transport type.
 *
 * macOS names it after the machine ("MacBook Pro Microphone"). Windows names it
 * after the driver: "Microphone Array (Realtek(R) Audio)", "Microphone Array
 * (2- Intel® Smart Sound Technology for Digital Microphones)", "Microphone
 * Array (AMD Audio Device)". A webcam or a Kinect can be a "Microphone Array"
 * too, so on Windows the maker of the sound chip has to be in the name.
 */
const OWN = /macbook|built[- ]?in|imac|mac\s+studio|mac\s+mini|internal/i;
const WINDOWS_ARRAY = /^(?:microphone array|mikrofonarray)\s*\(.*(?:realtek|intel|amd|conexant|synaptics|cirrus|qualcomm)/i;

export function isBuiltInMicrophoneName(name: string, platform: NodeJS.Platform): boolean {
  return OWN.test(name) || (platform === 'win32' && WINDOWS_ARRAY.test(name.trim()));
}
