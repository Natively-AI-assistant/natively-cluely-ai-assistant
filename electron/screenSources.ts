// The pictures of the screens a screenshot is made from.
//
// Windows: one GDI copy per monitor on a worker thread (native-module/src/screen_grab.rs).
// desktopCapturer sets up desktop duplication for every picture on the main process's
// thread, and the whole app stood still for 0.6-1.3 s (2026-12-29). Whatever the copy
// cannot answer goes to desktopCapturer, as before.
// macOS (and Linux): desktopCapturer, unchanged.
import { desktopCapturer, nativeImage, screen } from "electron"
import { loadNativeModule } from "./audio/nativeModuleLoader"

export type ScreenSource = Pick<Electron.DesktopCapturerSource, "id" | "name" | "display_id" | "thumbnail">
type Size = { width: number; height: number }
type GrabMonitor = (x: number, y: number, width: number, height: number) => Promise<Buffer | null>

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

async function copyMonitors(displays: Electron.Display[], box: Size, findGrab: () => GrabMonitor | undefined): Promise<ScreenSource[] | null> {
  try {
    const grab = findGrab()
    if (typeof grab !== "function" || displays.length === 0) return null
    const sources: ScreenSource[] = []
    for (const display of displays) {
      const { x, y, width, height } = screen.dipToScreenRect(null, display.bounds)
      const bgra = await grab(x, y, width, height)
      if (!bgra) {
        console.warn(`[ScreenshotHelper] No copy of the ${width}x${height} monitor at ${x},${y}, using desktopCapturer`)
        return null
      }
      const picture = nativeImage.createFromBitmap(bgra, { width, height })
      // desktopCapturer fits the picture into the size asked for, and never enlarges it.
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
