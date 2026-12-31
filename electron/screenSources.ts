// The pictures of the screens a screenshot is made from.
//
// Windows: one GDI copy per monitor on a worker thread (native-module/src/screen_grab.rs).
// desktopCapturer sets up desktop duplication for every picture on the main process's
// thread, and the whole app stood still for 0.6-1.3 s (2026-12-29). Whatever the copy
// cannot answer goes to desktopCapturer, as before.
// macOS (and Linux): desktopCapturer, unchanged.
import { desktopCapturer, nativeImage, screen } from "electron"
import { loadNativeModule } from "./audio/nativeModuleLoader"
import sharp from "./utils/lazySharp"

export type ScreenSource = Pick<Electron.DesktopCapturerSource, "id" | "name" | "display_id" | "thumbnail">
type Size = { width: number; height: number }
type GrabMonitor = (x: number, y: number, width: number, height: number) => Promise<(Size & { bgra: Buffer }) | null>

/** `displays`: the ones the picture is needed of. `thumbnailSize`: what desktopCapturer is asked for. */
export async function getScreenSources(
  displays: Electron.Display[],
  thumbnailSize: Size,
  platform: NodeJS.Platform = process.platform,
  findGrab: () => GrabMonitor | undefined = () => loadNativeModule()?.grabMonitor
): Promise<ScreenSource[]> {
  if (platform === "win32") {
    const copied = await copyMonitors(displays, thumbnailSize, findGrab)
    if (copied) return copied
  }
  return desktopCapturer.getSources({ types: ["screen"], thumbnailSize })
}

/**
 * The picture as a PNG file. Windows: packed on a side thread, the very same pixels.
 * nativeImage.toPNG() packs on the main process's thread and held the whole app for
 * 0.12-0.2 s with a full screen (2026-12-29). A picture with see-through parts (a pasted
 * one) keeps them: toPNG(). macOS: toPNG(), unchanged.
 */
export async function pngOf(picture: Electron.NativeImage, platform: NodeJS.Platform = process.platform): Promise<Buffer> {
  if (platform === "win32") {
    try {
      const { width, height } = picture.getSize()
      const bgra = picture.toBitmap()
      if (width > 0 && bgra.length === width * height * 4 && isOpaque(bgra)) {
        return await sharp(bgra, { raw: { width, height, channels: 4 } })
          .removeAlpha()
          .recomb([[0, 0, 1], [0, 1, 0], [1, 0, 0]]) // blue first -> red first
          .png({ compressionLevel: 3 })
          .toBuffer()
      }
    } catch (error) {
      console.warn("[ScreenshotHelper] The picture could not be packed on the side:", (error as Error)?.message ?? error)
    }
  }
  return picture.toPNG()
}

function isOpaque(bgra: Buffer): boolean {
  for (let i = 3; i < bgra.length; i += 4) if (bgra[i] !== 255) return false
  return true
}

async function copyMonitors(displays: Electron.Display[], box: Size, findGrab: () => GrabMonitor | undefined): Promise<ScreenSource[] | null> {
  try {
    const grab = findGrab()
    if (typeof grab !== "function" || displays.length === 0) return null
    const sources: ScreenSource[] = []
    for (const display of displays) {
      // Rounded up to whole points and back: up to a few pixels more than the monitor has.
      const asked = screen.dipToScreenRect(null, display.bounds)
      const copy = await grab(asked.x, asked.y, asked.width, asked.height)
      if (!copy) {
        console.warn(`[ScreenshotHelper] No copy of the ${asked.width}x${asked.height} monitor at ${asked.x},${asked.y}, using desktopCapturer`)
        return null
      }
      const { width, height } = copy
      const picture = nativeImage.createFromBitmap(copy.bgra, { width, height })
      // Into the size asked for, as desktopCapturer does; a smaller one stays as it is (every crop reads the real size).
      const fit = Math.min(1, box.width / width, box.height / height)
      const thumbnail = fit < 1
        ? picture.resize({ width: Math.round(width * fit), height: Math.round(height * fit), quality: "best" })
        : picture
      if (thumbnail.isEmpty()) return null
      sources.push({ id: `screen:${display.id}:0`, name: `Screen ${sources.length + 1}`, display_id: String(display.id), thumbnail })
    }
    return sources
  } catch (error) {
    console.warn("[ScreenshotHelper] The monitor could not be copied, using desktopCapturer:", (error as Error)?.message ?? error)
    return null
  }
}
