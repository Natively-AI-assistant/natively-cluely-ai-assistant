/**
 * Settings > Audio > Test Sound: a one-second tone on the chosen output.
 *
 * The device list in Settings comes from the native audio module, whose ids
 * Chromium does not know, so a picked device is found by its name.
 *
 * Chromium is asked for its devices only when one was picked. Asking starts its
 * device watcher, which starts a crashing audio service again at once, for as
 * long as the app runs (Electron 43.7.7: 45 to 105 restarts in 8 seconds, none
 * without the watcher). On a PC with a broken audio driver that was one crash
 * every 0.2 s until the app was closed.
 */

export interface PickedOutput { id: string; name: string }
type DeviceLike = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>;

export interface TestSoundDeps {
  AudioContextCtor: new () => AudioContext;
  /** The output the user picked; null, or no id, or 'default', is the system's own. */
  output: PickedOutput | null;
  listDevices: () => Promise<readonly DeviceLike[]>;
}

const plain = (s: string) => s.trim().toLowerCase();

/** Chromium's id for an output named by the native module, or null when it has none. */
export function chromiumOutputFor(name: string, devices: readonly DeviceLike[]): string | null {
  const want = plain(name || '');
  if (!want) return null;
  // 'default' and 'communications' repeat a real device under a role's name.
  const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const hit = outputs.find((d) => plain(d.label) === want)
    // macOS: "MacBook Air Speakers" is "MacBook Air Speakers (Built-in)" here.
    ?? outputs.find((d) => plain(d.label).startsWith(`${want} (`));
  return hit?.deviceId ?? null;
}

export async function playTestSound({ AudioContextCtor, output, listDevices }: TestSoundDeps): Promise<void> {
  const ctx = new AudioContextCtor();
  const close = () => { void ctx.close().catch(() => { /* already closed */ }); };
  try {
    if (ctx.state === 'suspended') await ctx.resume();

    if (output?.id && output.id !== 'default') {
      try {
        const sink = chromiumOutputFor(output.name, await listDevices());
        if (sink) await (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(sink);
      } catch (e) {
        console.warn('Test sound: the picked output could not be used, playing on the default one', e);
      }
    }

    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(523.25, ctx.currentTime);
    gain.gain.setValueAtTime(0.5, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 1.0);
    // An open context keeps the output device in use after the tone.
    oscillator.onended = close;
    oscillator.start();
    oscillator.stop(ctx.currentTime + 1.0);
  } catch (e) {
    close();
    throw e;
  }
}
