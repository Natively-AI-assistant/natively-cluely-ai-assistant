// What kind of device a meeting's microphone or speaker is, read from its name
// (2026-12-17). The name often holds the user's own ("Ann's AirPods"), so only
// the kind is ever sent; the name stays here.
//
// Neither the native module nor Chromium says how a device is connected, so the
// name is all there is. It is enough for the devices that explain a bad
// transcript: a Bluetooth headset in call mode, a virtual cable that carries
// nothing, a USB microphone. A name that does not say is 'unknown'.
//
// Pure: no electron, no native module. The platform is an argument.

/** Software devices, on both systems. */
const VIRTUAL = /\b(?:virtual|vb-audio|voicemeeter|vaio|blackhole|soundflower|loopback|obs|krisp|voicemod|nvidia broadcast|zoomaudiodevice|microsoft teams audio|steam streaming|aggregate device|multi-output device|ndi|ishowu)\b|\bcable (?:input|output)\b|natively/
/** A Bluetooth headset's own USB receiver: the computer sees a USB device. */
const USB_RECEIVER = /\b(?:usb|dongle|jabra link|receiver)\b/
const BLUETOOTH = /hands-?free|\bhfp\b|\ba2dp\b|\bbluetooth\b|airpods|\bbeats\b|\bbose\b|\bsony w[hf]\b|\bw[hf]-\d{3,4}|\b(?:galaxy|pixel|nothing|redmi|oneplus) ?buds|\bear(?:buds?|pods pro)\b|\bsoundcore\b|\bjbl\b|\btws\b/
/** Devices sold only with a USB plug. */
const USB = /\bwebcam\b|\bweb camera\b|\bc9[0-9]{2}e?\b|\bbrio\b|\byeti\b|\bsnowball\b|\bscarlett\b|\bfocusrite\b|\bquadcast\b|\belgato\b|\brode nt|\bblue microphones\b/
/** The sound of a monitor or TV over HDMI or DisplayPort: neither built in nor USB. */
const DISPLAY = /\bhdmi\b|\bdisplayport\b|\bdisplay audio\b|\bnvidia\b|\bamd high definition\b/
const BUILTIN = {
  darwin: /\bmacbook\b|\bimac\b|\bmac (?:mini|studio|pro)\b|\bbuilt-?in\b|\binternal\b|^external (?:headphones|microphone)$/,
  win32: /\brealtek\b|\bsmart sound\b|\bconexant\b|\bsynaptics\b|\bcirrus logic\b|\bhigh definition audio\b|\bmicrophone array\b|\binternal\b|\bbuilt-?in\b/,
}

/**
 * @param {string} platform process.platform
 * @param {unknown} deviceName the name (or the native id, which is the name with ":input" or ":output" after it)
 * @returns {'builtin' | 'usb' | 'bluetooth' | 'virtual' | 'unknown'}
 */
export function deviceKind(platform, deviceName) {
  const builtin = Object.hasOwn(BUILTIN, platform) ? BUILTIN[platform] : null
  if (!builtin || typeof deviceName !== 'string') return 'unknown'
  const name = deviceName
    .replace(/:(?:input|output)$/i, '')
    .replace(/\((?:r|tm|c)\)|[®™©]/gi, '')
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  if (!name) return 'unknown'
  if (VIRTUAL.test(name)) return 'virtual'
  if (USB_RECEIVER.test(name)) return 'usb'
  if (BLUETOOTH.test(name)) return 'bluetooth'
  if (USB.test(name)) return 'usb'
  if (DISPLAY.test(name)) return 'unknown'
  return builtin.test(name) ? 'builtin' : 'unknown'
}
