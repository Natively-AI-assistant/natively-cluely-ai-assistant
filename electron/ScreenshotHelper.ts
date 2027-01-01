// ScreenshotHelper.ts

import path from "node:path"
import fs from "node:fs"
import { app, desktopCapturer, screen, systemPreferences } from "electron"
import { v4 as uuidv4 } from "uuid"
import util from "util"
import type { OverlayOptions } from "sharp"
import sharp from "./utils/lazySharp"
import { exec as execShell } from "child_process"
import { FORMULA_IMAGE_PREFIX } from "./services/formulaScreenshotHandoff"
import { isDeletableScreenshotPath } from "./utils/screenshotPathPolicy"
import { getScreenSources, pngOf, type ScreenSource } from "./screenSources"
import { deletePicturesNow, removeLeftoverPictures } from "./utils/leftoverPictures"
import { throughLock } from "./services/outputs/atomicFile"

// Module-level: promisified shell exec created once per process lifetime.
// Uses the shell-capable exec variant (not execFile) because Linux screenshot
// commands use shell operators (||, 2>/dev/null) that require a shell interpreter.
const shellExecAsync = util.promisify(execShell);

/**
 * Asserts that macOS screen recording permission is in a usable state.
 *
 * Statuses:
 *   'granted'        → OK, proceed.
 *   'denied'         → User explicitly revoked access. Throw — cannot capture.
 *   'restricted'     → MDM / parental controls. Throw — cannot fix programmatically.
 *   'not-determined' → The startup flow in initializeApp() is responsible for
 *                      triggering the one-time TCC dialog. If we reach this state
 *                      at screenshot time it means that startup dialog was dismissed
 *                      or failed. Throw a clear restart prompt rather than calling
 *                      getSources() again with no foreground window context.
 *
 * On non-Darwin platforms this is a no-op (always passes).
 */
function assertScreenRecordingPermission(): void {
  if (process.platform !== 'darwin') return;
  // Opt-in dev bypass ONLY — matches main.ts's isDevTccBypassEnabled() (see its
  // B5 comment: an unconditional !app.isPackaged bypass here meant screenshot
  // capture in every dev build silently skipped the real TCC check, so a dev
  // could never observe the "permission denied" failure a packaged,
  // unauthorized user actually hits). Requires BOTH !app.isPackaged and the
  // explicit env var — set NATIVELY_DEV_BYPASS_SCREEN_TCC=1 to restore the
  // legacy bypass for local screenshot testing.
  if (!app.isPackaged && process.env.NATIVELY_DEV_BYPASS_SCREEN_TCC === '1') return;
  const status = systemPreferences.getMediaAccessStatus('screen');
  switch (status) {
    case 'granted':
      return;
    case 'denied':
      throw new Error(
        'Screen Recording permission is denied. Enable it in System Settings > ' +
        'Privacy & Security > Screen Recording, then restart Natively.'
      );
    case 'restricted':
      throw new Error(
        'Screen Recording is restricted by a device policy (MDM or parental controls). ' +
        'Contact your administrator to allow screen capture.'
      );
    case 'not-determined':
      // The one-time TCC prompt should have fired at app startup (initializeApp).
      // If we land here it means the prompt was cancelled/failed — a second
      // getSources() call without a focused window will create a worse UX (dialog
      // appears behind other apps on macOS Sequoia). Tell the user to restart instead.
      throw new Error(
        'Screen Recording permission has not been granted yet. ' +
        'Please restart Natively — you will be prompted to grant access on next launch.'
      );
  }
}

/**
 * Finds the display that best contains the given rectangle.
 * Used to determine which monitor to capture for a selection area.
 * Falls back to primary display if no match is found.
 */
function getDisplayContainingRect(rect: Electron.Rectangle): Electron.Display {
  const displays = screen.getAllDisplays();
  
  // Find display that contains the center point
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  
  for (const display of displays) {
    const { x: dx, y: dy, width, height } = display.bounds;
    if (centerX >= dx && centerX < dx + width && centerY >= dy && centerY < dy + height) {
      return display;
    }
  }
  
  // Check if any part of the rect is on this display
  for (const display of displays) {
    const { x: dx, y: dy, width, height } = display.bounds;
    const displayRight = dx + width;
    const displayBottom = dy + height;
    const rectRight = rect.x + rect.width;
    const rectBottom = rect.y + rect.height;
    
    // Check for overlap
    if (rect.x < displayRight && rectRight > dx && rect.y < displayBottom && rectBottom > dy) {
      return display;
    }
  }
  
  return screen.getPrimaryDisplay();
}

/**
 * Upper bound on the thumbnail↔bounds ratio. Guards against a NaN/Infinity or an
 * absurd ratio when sourceSize >> bounds due to a DPI mismatch (see the historical
 * fix in getDisplaysIntersectingSelection). 10 comfortably covers every real HiDPI
 * factor (macOS 3×, Windows 3×) while still catching garbage.
 */
const MAX_THUMBNAIL_RATIO = 10;

/**
 * Maps an absolute-screen selection rectangle into crop coordinates in a
 * desktopCapturer thumbnail's pixel space.
 *
 * This is the single source of truth for crop-coordinate math shared by BOTH the
 * single-display path (captureWithDesktopCapturer) and the multi-display path
 * (getDisplaysIntersectingSelection). It exists to prevent the two paths from
 * drifting: the single-display path previously multiplied by display.scaleFactor
 * (correct only if Electron returns a native-pixel thumbnail), while the
 * multi-display path derived the ratio from the actual thumbnail size. When macOS
 * returned a 1× thumbnail the scaleFactor assumption produced an out-of-bounds crop
 * that silently degraded to a full-screen capture.
 *
 * The ratio is derived from the ACTUAL returned thumbnail size vs the display
 * bounds, so it is correct whether Electron hands back a 1× (logical) or a
 * native-2×/3× thumbnail.
 *
 * @param sourceSize   Size of the thumbnail actually returned by desktopCapturer, in pixels.
 * @param displayBounds The display's logical bounds (screen coordinates).
 * @param areaAbs      The selection rectangle in absolute screen coordinates.
 * @returns A crop rect in thumbnail-pixel coordinates, clamped into [0, sourceSize].
 *          May be empty (width or height 0) when the selection does not overlap the
 *          thumbnail — callers decide whether that is an error or a tolerable partial
 *          intersection.
 */
export function computeThumbnailCrop(
  sourceSize: { width: number; height: number },
  displayBounds: Electron.Rectangle,
  areaAbs: Electron.Rectangle
): { x: number; y: number; width: number; height: number } {
  // Ratio between thumbnail pixels and logical display units. Derived from the
  // real returned size — NOT assumed from scaleFactor — so a 1× thumbnail and a
  // native-2× thumbnail both map correctly.
  let ratioX = displayBounds.width > 0 ? sourceSize.width / displayBounds.width : 1;
  let ratioY = displayBounds.height > 0 ? sourceSize.height / displayBounds.height : 1;

  // Guard against NaN/Infinity (e.g. zero bounds) and absurd ratios.
  if (!isFinite(ratioX) || ratioX > MAX_THUMBNAIL_RATIO) {
    ratioX = MAX_THUMBNAIL_RATIO;
  }
  if (!isFinite(ratioY) || ratioY > MAX_THUMBNAIL_RATIO) {
    ratioY = MAX_THUMBNAIL_RATIO;
  }

  // Convert the absolute selection into thumbnail pixel coordinates relative to
  // this display's top-left corner.
  const rawX = (areaAbs.x - displayBounds.x) * ratioX;
  const rawY = (areaAbs.y - displayBounds.y) * ratioY;
  const rawWidth = areaAbs.width * ratioX;
  const rawHeight = areaAbs.height * ratioY;

  // Clamp the origin into [0, sourceSize]. Using Math.min against the source size
  // (not just Math.max(0, ...)) is what prevents cropX + width from ever exceeding
  // the image: once the origin is clamped, the remaining width/height are derived
  // FROM the clamped origin so they can only ever shrink, never go negative.
  const x = Math.round(Math.max(0, Math.min(rawX, sourceSize.width)));
  const y = Math.round(Math.max(0, Math.min(rawY, sourceSize.height)));
  const width = Math.round(Math.max(0, Math.min(rawWidth, sourceSize.width - x)));
  const height = Math.round(Math.max(0, Math.min(rawHeight, sourceSize.height - y)));

  return { x, y, width, height };
}


/**
 * Represents a portion of the selection that lies on a specific display.
 */
interface DisplayCapture {
  display: Electron.Display;
  /** The intersection of selection with this display (in screen coordinates) */
  intersection: Electron.Rectangle;
  /** Buffer containing the cropped image data */
  imageBuffer: Buffer;
}

/**
 * Calculates which displays intersect with the given selection area.
 * Returns an array of display captures with their intersection rectangles.
 */
async function getDisplaysIntersectingSelection(
  selection: Electron.Rectangle
): Promise<DisplayCapture[]> {
  // Guard: abort early with a clear message if screen recording is not allowed.
  // Without this check, getSources() returns black thumbnails silently — the same
  // production bug that affected single-display captures (issue #133).
  assertScreenRecordingPermission();

  const displays = screen.getAllDisplays();
  const selectionRight = selection.x + selection.width;
  const selectionBottom = selection.y + selection.height;

  // Get all screen sources for desktopCapturer
  let sources: ScreenSource[];

  // Determine appropriate thumbnail size - use largest display
  let maxWidth = 0;
  let maxHeight = 0;
  for (const display of displays) {
    const { width, height } = display.bounds;
    const scaledWidth = Math.round(width * display.scaleFactor);
    const scaledHeight = Math.round(height * display.scaleFactor);
    maxWidth = Math.max(maxWidth, scaledWidth);
    maxHeight = Math.max(maxHeight, scaledHeight);
  }

  try {
    const touched = displays.filter(({ bounds }) =>
      selection.x < bounds.x + bounds.width && selectionRight > bounds.x &&
      selection.y < bounds.y + bounds.height && selectionBottom > bounds.y);
    sources = await getScreenSources(touched, { width: maxWidth, height: maxHeight });
  } catch (error) {
    console.error('[ScreenshotHelper] Failed to get desktop sources:', error);
    throw error;
  }
  
  console.log(`[ScreenshotHelper] Found ${sources.length} screen sources for ${displays.length} displays`);
  
  // Build a map of source by display_id for reliable matching
  // On Windows, source.display_id is a string representation of the display id
  const sourceByDisplayId = new Map<string, ScreenSource>();
  for (const src of sources) {
    if ('display_id' in src && src.display_id) {
      sourceByDisplayId.set(src.display_id, src);
      console.log(`[ScreenshotHelper] Registered source: ${src.name} with display_id: ${src.display_id}`);
    }
  }
  
  const captures: DisplayCapture[] = [];
  
  // For each display, check if selection intersects with it
  for (const display of displays) {
    const { x: dx, y: dy, width: dWidth, height: dHeight } = display.bounds;
    const displayRight = dx + dWidth;
    const displayBottom = dy + dHeight;
    
    // Check if selection intersects with this display
    const intersectsX = selection.x < displayRight && selectionRight > dx;
    const intersectsY = selection.y < displayBottom && selectionBottom > dy;
    
    if (!intersectsX || !intersectsY) {
      continue;
    }
    
    // Calculate intersection
    const intersection: Electron.Rectangle = {
      x: Math.max(selection.x, dx),
      y: Math.max(selection.y, dy),
      width: Math.min(selectionRight, displayRight) - Math.max(selection.x, dx),
      height: Math.min(selectionBottom, displayBottom) - Math.max(selection.y, dy)
    };
    
    console.log(`[ScreenshotHelper] Selection intersects with display ${display.id}:`, intersection);
    
    const scaleFactor = display.scaleFactor;
    
    // Find the corresponding source using the pre-built map
    const displayIdStr = display.id.toString();
    let source = sourceByDisplayId.get(displayIdStr);
    
    // Fallback: index-based matching (less reliable)
    if (!source) {
      console.warn(`[ScreenshotHelper] display_id ${displayIdStr} not found in sources, using index-based fallback`);
      const displayIndex = displays.findIndex(d => d.id === display.id);
      if (displayIndex === -1) {
        console.error(`[ScreenshotHelper] CRITICAL: Display ${display.id} not found in displays array. Available displays:`, displays.map(d => d.id));
      } else if (displayIndex >= sources.length) {
        console.warn(`[ScreenshotHelper] Index ${displayIndex} out of bounds for sources (${sources.length} sources). Using first source.`);
      } else {
        console.log(`[ScreenshotHelper] Fallback: matched display[${displayIndex}] to sources[${displayIndex}] = ${sources[displayIndex]?.name || 'unknown'}`);
      }
      source = sources[displayIndex] || sources[0];
    }
    
    if (!source) {
      source = sources[0];
    }
    
    console.log(`[ScreenshotHelper] Final source for display ${display.id}: ${source.name}`);
    
    // Get source thumbnail info
    const sourceSize = source.thumbnail.getSize();
    console.log(`[ScreenshotHelper] Source thumbnail size: ${sourceSize.width}x${sourceSize.height}, display bounds: ${display.bounds.width}x${display.bounds.height}`);

    // CRITICAL: desktopCapturer returns thumbnail in DISPLAY'S NATIVE resolution
    // NOT scaled to a common size. Different displays may have different resolutions.
    //
    // We need to normalize crop coordinates to the thumbnail's coordinate system.
    // computeThumbnailCrop() derives the ratio from the ACTUAL thumbnail size vs
    // the display bounds (density-agnostic) and clamps the result into image bounds
    // — the shared helper both this path and the single-display path now use so
    // their crop math can never diverge again.
    const clampedCrop = computeThumbnailCrop(sourceSize, display.bounds, intersection);

    console.log(`[ScreenshotHelper] Crop params: x=${clampedCrop.x}, y=${clampedCrop.y}, w=${clampedCrop.width}, h=${clampedCrop.height}`);

    const cropped = source.thumbnail.crop(clampedCrop);
    
    captures.push({
      display,
      intersection,
      imageBuffer: await pngOf(cropped)
    });
  }
  
  return captures;
}

/**
 * Checks if the selection spans multiple displays.
 */
function isMultiDisplaySelection(selection: Electron.Rectangle): boolean {
  const displays = screen.getAllDisplays();
  
  if (displays.length < 2) {
    return false;
  }
  
  let displaysHit = 0;
  
  for (const display of displays) {
    const { x: dx, y: dy, width: dWidth, height: dHeight } = display.bounds;
    const displayRight = dx + dWidth;
    const displayBottom = dy + dHeight;
    
    const intersectsX = selection.x < displayRight && (selection.x + selection.width) > dx;
    const intersectsY = selection.y < displayBottom && (selection.y + selection.height) > dy;
    
    if (intersectsX && intersectsY) {
      displaysHit++;
    }
  }
  
  return displaysHit > 1;
}

/**
 * Stitches multiple display captures into a single image.
 * Handles different DPI scales by normalizing all captures to the same physical pixel scale.
 */
async function stitchImages(captures: DisplayCapture[], selection: Electron.Rectangle): Promise<Buffer> {
  if (captures.length === 0) {
    throw new Error('No captures to stitch');
  }
  
  if (captures.length === 1) {
    // Single display - no stitching needed
    return captures[0].imageBuffer;
  }
  
  console.log(`[ScreenshotHelper] Stitching ${captures.length} display captures`);
  console.log(`[ScreenshotHelper] Selection bounds: x=${selection.x}, y=${selection.y}, width=${selection.width}, height=${selection.height}`);
  
  // Memory consideration: All capture buffers are held in memory until stitchImages completes.
  // For 4K monitors, this could mean ~33MB per capture × number of captures.
  // Example: 4 monitors × 4K × RGBA = ~132MB peak memory usage during stitching.
  // Future optimization: Process captures one at a time to reduce peak memory.
  
  // Log each capture's details
  for (let i = 0; i < captures.length; i++) {
    const cap = captures[i];
    console.log(`[ScreenshotHelper] Capture ${i}: display=${cap.display.id}, displayBounds=(${cap.display.bounds.x}, ${cap.display.bounds.y}, ${cap.display.bounds.width}x${cap.display.bounds.height})`);
    console.log(`[ScreenshotHelper] Capture ${i}: intersection=(${cap.intersection.x}, ${cap.intersection.y}, ${cap.intersection.width}x${cap.intersection.height})`);
  }
  
  // Output dimensions in physical pixels (same as selection)
  const outputWidth = Math.round(selection.width);
  const outputHeight = Math.round(selection.height);
  
  console.log(`[ScreenshotHelper] Output dimensions: ${outputWidth}x${outputHeight}`);
  
  // Process each capture: resize to fit the output scale
  const composites: OverlayOptions[] = [];
  
  try {
    for (const capture of captures) {
      // Calculate where this capture goes in output coordinates (physical pixels)
      const outputOffsetX = Math.round(capture.intersection.x - selection.x);
      const outputOffsetY = Math.round(capture.intersection.y - selection.y);
      
      // Calculate the target size for this capture in output coordinates
      const targetWidth = Math.round(capture.intersection.width);
      const targetHeight = Math.round(capture.intersection.height);
      
      // Get current image dimensions
      const metadata = await sharp(capture.imageBuffer).metadata();
      const srcWidth = metadata.width || 1;
      const srcHeight = metadata.height || 1;
      
      console.log(`[ScreenshotHelper] Capture at (${outputOffsetX}, ${outputOffsetY}), source: ${srcWidth}x${srcHeight}, target: ${targetWidth}x${targetHeight}`);
      
      // Resize the capture to target dimensions to normalize DPI scales
      const resizedBuffer = await sharp(capture.imageBuffer)
        .resize(targetWidth, targetHeight, { fit: 'fill' })
        .png()
        .toBuffer();
      
      composites.push({
        input: resizedBuffer,
        left: outputOffsetX,
        top: outputOffsetY
      });
      
      console.log(`[ScreenshotHelper] Resized capture to ${targetWidth}x${targetHeight}`);
    }
  } catch (error) {
    console.error('[ScreenshotHelper] Error processing capture buffers:', error);
    throw new Error(`Failed to process screenshot buffers: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
  
  // Create a transparent canvas of the output size and composite all images
  let stitched: Buffer;
  try {
    stitched = await sharp({
      create: {
        width: outputWidth,
        height: outputHeight,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      }
    })
    .composite(composites)
    .png()
    .toBuffer();
  } catch (error) {
    console.error('[ScreenshotHelper] Error creating stitched image:', error);
    throw new Error(`Failed to create stitched screenshot: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
  
  console.log(`[ScreenshotHelper] Stitched image created: ${outputWidth}x${outputHeight}`);
  
  return stitched;
}

/**
 * One meeting app window, as a picture: for "Snapshot shared screens"
 * (services/meeting/ScreenShareContext.ts), which reads another person's
 * shared screen out of the Zoom / Teams window it is shown in. A window
 * source rather than the whole display: the window is captured even when
 * something covers it, and Natively's own overlay is never in it.
 *
 * Same permission gate as every other screenshot (assertScreenRecordingPermission:
 * macOS Screen Recording must already be granted; it is never asked for from
 * here, so this never opens a system prompt). Windows needs no permission.
 * Returns null when no window with one of these titles is on screen.
 */
export async function captureWindowThumbnail(titles: string[], maxEdge: number = 1600): Promise<Electron.NativeImage | null> {
  const wanted = new Set(titles.map((t) => t.trim()).filter(Boolean));
  if (wanted.size === 0) return null;
  assertScreenRecordingPermission();
  const edge = Math.max(320, Math.min(2400, Math.round(maxEdge)));
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: edge, height: edge },
    fetchWindowIcons: false,
  });
  let best: Electron.NativeImage | null = null;
  let bestArea = 0;
  for (const source of sources) {
    if (!wanted.has(source.name.trim()) || source.thumbnail.isEmpty()) continue;
    const { width, height } = source.thumbnail.getSize();
    if (width * height > bestArea) {
      best = source.thumbnail;
      bestArea = width * height;
    }
  }
  return best;
}

export class ScreenshotHelper {
  private screenshotQueue: string[] = []
  private extraScreenshotQueue: string[] = []
  private readonly MAX_SCREENSHOTS = 5
  // The extension's formula images (#645), one list per capture, kept apart
  // from the queues so they never push out the user's own screenshots.
  private formulaImageCaptures: string[][] = []
  // The first and last formula number each of those shows.
  private formulaImageRanges = new Map<string, [number, number]>()
  // The newest capture's, and the one before it in case an answer is still
  // reading those.
  private readonly MAX_FORMULA_IMAGE_CAPTURES = 2
  // Pictures made from a queued one (the browser-page crop of a refused answer).
  private derivedImages: string[] = []

  private readonly screenshotDir: string
  private readonly extraScreenshotDir: string

  private view: "queue" | "solutions" = "queue"

  constructor(view: "queue" | "solutions" = "queue") {
    this.view = view

    // Initialize directories
    this.screenshotDir = path.join(app.getPath("userData"), "screenshots")
    this.extraScreenshotDir = path.join(
      app.getPath("userData"),
      "extra_screenshots"
    )

    // Create directories if they don't exist
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir)
    }
    if (!fs.existsSync(this.extraScreenshotDir)) {
      fs.mkdirSync(this.extraScreenshotDir)
    }
  }

  /**
   * Captures a screenshot using Electron's native desktopCapturer API.
   * Supports multi-monitor setups by selecting the appropriate display source.
   *
   * @param outputPath Path to save the PNG file
   * @param area Optional rectangle to crop the screenshot (in screen coordinates)
   * @throws Error if screen capture fails or permissions are denied
   */
  private async captureWithDesktopCapturer(
    outputPath: string,
    area?: Electron.Rectangle,
    preferredDisplay?: Electron.Display,
    onTaken?: () => void
  ): Promise<void> {
    // Abort early if screen recording is not usable. assertScreenRecordingPermission()
    // covers all macOS TCC states (denied, restricted, not-determined) with clear
    // user-facing messages. On non-Darwin platforms this is a no-op.
    assertScreenRecordingPermission();

    let targetDisplay: Electron.Display;

    if (preferredDisplay) {
      targetDisplay = preferredDisplay;
    } else if (area) {
      // Find which display contains the selection area
      targetDisplay = getDisplayContainingRect(area);
    } else {
      targetDisplay = screen.getPrimaryDisplay();
    }
    
    const { scaleFactor } = targetDisplay;
    const displayBounds = targetDisplay.bounds;
    
    console.log(`[ScreenshotHelper] Target display bounds: ${JSON.stringify(displayBounds)}, scale: ${scaleFactor}`);
    
    let sources: ScreenSource[];

    try {
      // thumbnailSize: request the display's LOGICAL resolution as a latency hint.
      // Requesting w×scaleFactor would force Electron to decode a 2×–3× larger
      // texture (e.g. 5120×3200 on a Retina 2× display) in a blocking main-thread
      // call, adding 50–200ms with zero quality benefit since we immediately write
      // the result to PNG.
      //
      // IMPORTANT: the actual pixel size of the returned thumbnail is NOT guaranteed
      // to equal what we request, and whether Electron returns a 1× (logical) or a
      // native-2×/3× image is a version- and OS-dependent behaviour. Do NOT assume a
      // density here. The crop math below reads image.getSize() and derives the ratio
      // from the real returned size (via computeThumbnailCrop), so it is correct for
      // either case. (Assuming native pixels + multiplying by scaleFactor is exactly
      // the latent bug that turned right/bottom selections into full-screen captures.)
      const thumbnailSize = {
        width: displayBounds.width,
        height: displayBounds.height
      };

      sources = await getScreenSources([targetDisplay], thumbnailSize);
      console.log(`[ScreenshotHelper] Found ${sources.length} screen source(s)`);
    } catch (error) {
      console.error('[ScreenshotHelper] desktopCapturer.getSources failed:', error);
      // Handle specific error types
      if ((error as NodeJS.ErrnoException).name === 'NotAllowedError') {
        // Only macOS has a TCC-style Screen Recording permission pane.
        // On Windows/Linux NotAllowedError from desktopCapturer typically
        // means the compositor refused the request — not a user-fixable
        // OS permission — so we surface a platform-neutral message.
        throw new Error(
          process.platform === 'darwin'
            ? 'Screen capture permission denied. Please grant screen recording permission in System Settings > Privacy & Security > Screen Recording.'
            : 'Screen capture permission denied by the OS. Please try again or restart Natively.'
        );
      }
      if ((error as NodeJS.ErrnoException).name === 'NotFoundError') {
        throw new Error('No screen sources available. Please ensure at least one display is connected.');
      }
      throw new Error(`Failed to capture screen: ${(error as Error).message}`);
    }

    if (sources.length === 0) {
      console.error('[ScreenshotHelper] No screen sources found');
      throw new Error(
        process.platform === 'darwin'
          ? 'No screen sources available. Check screen recording permissions in System Settings > Privacy & Security > Screen Recording.'
          : 'No screen sources available. Please ensure at least one display is connected.'
      );
    }

    // Find the source matching our target display using reliable display_id mapping
    const targetDisplayId = targetDisplay.id.toString();
    let selectedSource: ScreenSource | null = null;
    
    // Build a map of sources by display_id (same logic as in getDisplaysIntersectingSelection)
    for (const source of sources) {
      if ('display_id' in source && source.display_id) {
        console.log(`[ScreenshotHelper] Source: ${source.name}, display_id: ${source.display_id}`);
        if (source.display_id === targetDisplayId) {
          selectedSource = source;
          console.log(`[ScreenshotHelper] Matched source by display_id: ${source.display_id}`);
        }
      }
    }
    
    // Last resort: use first source. This means we may be capturing the WRONG
    // display — surface it at error level with the counts so a mismatch is obvious
    // in field logs (control flow unchanged: sources[0] is the only fallback we have).
    if (!selectedSource) {
      console.error(
        `[ScreenshotHelper] display_id ${targetDisplayId} not matched in ${sources.length} source(s) ` +
        `for ${screen.getAllDisplays().length} display(s) — falling back to sources[0] (may be the wrong display)`
      );
      selectedSource = sources[0];
    }
    
    console.log(`[ScreenshotHelper] Final source: ${selectedSource.name} (id: ${selectedSource.id})`);
    
    onTaken?.();
    let image = selectedSource.thumbnail;

    if (area) {
      // Crop rect: area is in absolute screen coordinates. Derive the crop from the
      // ACTUAL returned thumbnail size (not the assumed scaleFactor) via the shared
      // helper, so a 1× or a native-2×/3× thumbnail both map correctly. Multiplying
      // by scaleFactor assuming native pixels is exactly what silently turned
      // right/bottom selections into full-screen captures.
      const sourceSize = image.getSize();

      // Field diagnostic: a density mismatch between the returned thumbnail and the
      // logical bounds is immediately visible here. ratioX≈1 means Electron handed
      // back a 1× image; ratioX≈scaleFactor means native pixels. Log-only — behaviour
      // does NOT branch on this.
      console.log(
        `[ScreenshotHelper] Crop density check: sourceSize=${sourceSize.width}x${sourceSize.height}, ` +
        `displayBounds=${displayBounds.width}x${displayBounds.height}, scaleFactor=${scaleFactor}, ` +
        `ratioX=${(displayBounds.width > 0 ? sourceSize.width / displayBounds.width : 0).toFixed(3)}`
      );

      const croppedArea = computeThumbnailCrop(sourceSize, displayBounds, area);

      console.log(`[ScreenshotHelper] Cropping relative to display: ${JSON.stringify(croppedArea)}`);

      // Fail LOUDLY on an empty/invalid crop. A region capture that cannot be cropped
      // must NEVER fall through to writing the uncropped full thumbnail — that is both
      // the "entire screen" symptom and a privacy footgun. The thrown message is
      // deliberately distinct from "Selection cancelled" so the IPC layer surfaces it
      // as a real failure rather than mislabelling it as a user cancel.
      if (croppedArea.width <= 0 || croppedArea.height <= 0) {
        throw new Error(
          `Region capture failed: selection did not map to a valid crop ` +
          `(area=${JSON.stringify(area)}, thumbnail=${sourceSize.width}x${sourceSize.height}, ` +
          `computed=${JSON.stringify(croppedArea)}).`
        );
      }

      image = image.crop(croppedArea);
    }

    try {
      await fs.promises.writeFile(outputPath, await pngOf(image));
      console.log(`[ScreenshotHelper] Screenshot saved to: ${outputPath}`);
    } catch (writeError) {
      console.error('[ScreenshotHelper] Failed to write screenshot to disk:', writeError);
      throw new Error(`Failed to save screenshot: ${(writeError as Error).message}`);
    }
  }

  /**
   * Captures a virtual screen region by reading the intersecting displays and stitching them.
   */
  private async captureStitchedDesktopArea(outputPath: string, area: Electron.Rectangle): Promise<void> {
    const captures = await getDisplaysIntersectingSelection(area);
    const stitchedBuffer = await stitchImages(captures, area);
    await fs.promises.writeFile(outputPath, stitchedBuffer);
    console.log(`[ScreenshotHelper] Stitched screenshot saved to: ${outputPath}`);
  }

  /**
   * Platform-aware screenshot command builder.
   * Linux-only in practice. macOS and Windows use desktopCapturer APIs instead.
   */
  private getScreenshotCommand(outputPath: string, interactive: boolean): string {
    // Safety: outputPath must be within our controlled directories.
    // Since we always construct paths using path.join(this.screenshotDir, uuidv4()),
    // this assertion guards against any future regression where external input could reach here.
    // This is a defense-in-depth measure against path traversal attacks.
    const userDataDir = app.getPath('userData');
    if (!outputPath.startsWith(userDataDir)) {
      throw new Error(`[ScreenshotHelper] Refusing shell command for path outside userData: ${outputPath}`);
    }
    const safePath = outputPath.replace(/"/g, '\\"');
    const platform = process.platform;
    if (platform === 'linux') {
      return interactive
        ? `gnome-screenshot -a -f "${safePath}" 2>/dev/null || scrot -s "${safePath}" 2>/dev/null || import "${safePath}"`
        : `gnome-screenshot -f "${safePath}" 2>/dev/null || scrot "${safePath}" 2>/dev/null || import -window root "${safePath}"`;
    }
    throw new Error(`Unsupported platform for screenshots: ${platform}`);
  }

  /** `onTaken`: the picture is in memory; what was hidden for it may come back while it is saved. */
  public async takeScreenshot(preferredDisplay?: Electron.Display, onTaken?: () => void): Promise<string> {
    try {
      console.log('[ScreenshotHelper] Taking screenshot...');

      let screenshotPath = ""

      if (this.view === "queue") {
        screenshotPath = path.join(this.screenshotDir, `${uuidv4()}.png`)
        console.log(`[ScreenshotHelper] Using queue directory: ${screenshotPath}`);
        // Both desktop platforms capture via desktopCapturer, and BOTH must
        // forward preferredDisplay. main.ts already resolves the display the
        // overlay / meeting is on (getTargetDisplayForFullScreenshot) and passes
        // it in; the old win32 branch dropped the argument, so the capture fell
        // through to screen.getPrimaryDisplay() and a multi-monitor Windows user
        // silently sent the model their PRIMARY screen instead of the one the
        // meeting was on. (Selective/cropper capture was unaffected — it passes
        // an explicit area, which routes through getDisplayContainingRect.)
        if (process.platform === 'darwin' || process.platform === 'win32') {
          await this.captureWithDesktopCapturer(screenshotPath, undefined, preferredDisplay, onTaken);
        } else {
          await shellExecAsync(this.getScreenshotCommand(screenshotPath, false))
        }

        await this.enqueue(screenshotPath, 'queue')
      } else {
        screenshotPath = path.join(this.extraScreenshotDir, `${uuidv4()}.png`)
        console.log(`[ScreenshotHelper] Using extra screenshots directory: ${screenshotPath}`);
        // Both desktop platforms capture via desktopCapturer, and BOTH must
        // forward preferredDisplay. main.ts already resolves the display the
        // overlay / meeting is on (getTargetDisplayForFullScreenshot) and passes
        // it in; the old win32 branch dropped the argument, so the capture fell
        // through to screen.getPrimaryDisplay() and a multi-monitor Windows user
        // silently sent the model their PRIMARY screen instead of the one the
        // meeting was on. (Selective/cropper capture was unaffected — it passes
        // an explicit area, which routes through getDisplayContainingRect.)
        if (process.platform === 'darwin' || process.platform === 'win32') {
          await this.captureWithDesktopCapturer(screenshotPath, undefined, preferredDisplay, onTaken);
        } else {
          await shellExecAsync(this.getScreenshotCommand(screenshotPath, false))
        }

        await this.enqueue(screenshotPath, 'extra')
      }

      console.log(`[ScreenshotHelper] Screenshot successful: ${screenshotPath}`);
      return screenshotPath
    } catch (error) {
      console.error('[ScreenshotHelper] Failed to take screenshot:', error);
      throw new Error(`Failed to take screenshot: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  public async takeSelectiveScreenshot(captureArea?: Electron.Rectangle, onTaken?: () => void): Promise<string> {
    try {
      console.log('[ScreenshotHelper] Taking selective screenshot...');
      console.log(`[ScreenshotHelper] Capture area: ${captureArea ? JSON.stringify(captureArea) : 'user selection'}`);

      const screenshotPath = path.join(this.screenshotDir, `selective-${uuidv4()}.png`)

      if ((process.platform === 'win32' || process.platform === 'darwin') && captureArea) {
        // Check if selection spans multiple displays
        const isMulti = isMultiDisplaySelection(captureArea);

        if (isMulti) {
          console.log('[ScreenshotHelper] Selection spans multiple displays - using stitched capture');
          await this.captureStitchedDesktopArea(screenshotPath, captureArea);
        } else {
          console.log('[ScreenshotHelper] Selection within single display - using standard capture');
          await this.captureWithDesktopCapturer(screenshotPath, captureArea, undefined, onTaken);
        }
      } else if (process.platform === 'linux') {
        // Linux: use interactive selection command
        console.log('[ScreenshotHelper] Using interactive selection');
        try {
          await shellExecAsync(this.getScreenshotCommand(screenshotPath, true))
        } catch (e: any) {
          console.warn('[ScreenshotHelper] User cancelled selection or error occurred:', e);
          throw new Error("Selection cancelled")
        }
      } else {
        throw new Error('Selection bounds are required for this platform');
      }

      // Verify file exists (user might have pressed Esc)
      if (!fs.existsSync(screenshotPath)) {
        console.warn('[ScreenshotHelper] Screenshot file not found after selection');
        throw new Error("Selection cancelled")
      }

      console.log(`[ScreenshotHelper] Selective screenshot successful: ${screenshotPath}`);

      // Add to queue so it appears in getScreenshots() and respects the cap
      await this.enqueue(screenshotPath, 'queue')

      return screenshotPath
    } catch (error) {
      console.error('[ScreenshotHelper] Failed to take selective screenshot:', error);
      throw error
    }
  }

  /**
   * Add a saved image to its queue, dropping (and deleting) the oldest past
   * MAX_SCREENSHOTS. The one place the cap lives, for captures and for images
   * that arrive from elsewhere (addExternalImage).
   */
  private async enqueue(imagePath: string, which: 'queue' | 'extra'): Promise<void> {
    const queue = which === 'queue' ? this.screenshotQueue : this.extraScreenshotQueue
    queue.push(imagePath)
    if (queue.length <= this.MAX_SCREENSHOTS) return
    const removedPath = queue.shift()
    if (!removedPath) return
    try {
      await fs.promises.unlink(removedPath)
      console.log(`[ScreenshotHelper] Removed old ${which === 'queue' ? '' : 'extra '}screenshot: ${removedPath}`)
    } catch (error) {
      console.warn(`[ScreenshotHelper] Failed to remove old ${which === 'queue' ? '' : 'extra '}screenshot: ${removedPath}`, error)
    }
  }

  /**
   * Save an image that did not come from this machine's screen (a photo or
   * screenshot sent from the Phone Mirror page) into the same queue a capture
   * would join, so every path that reads screenshots can use it. The caller
   * has already checked it is an image; the name is ours, never the sender's.
   */
  public async addExternalImage(
    data: Buffer,
    ext: 'jpg' | 'png' | 'webp',
    opts: { namePrefix?: string } = {},
  ): Promise<string> {
    // A prefix marks where the image came from (e.g. PHONE_IMAGE_PREFIX, which
    // the vision path reads). Letters, digits and dashes only: it is part of a
    // file name, never a path.
    const prefix = opts.namePrefix ?? ''
    if (!/^[a-z0-9-]*$/i.test(prefix)) throw new Error(`Invalid image name prefix: ${prefix}`)
    const which = this.view === 'queue' ? 'queue' : 'extra'
    const dir = which === 'queue' ? this.screenshotDir : this.extraScreenshotDir
    const imagePath = path.join(dir, `${prefix}${uuidv4()}.${ext}`)
    await fs.promises.writeFile(imagePath, data)
    await this.enqueue(imagePath, which)
    return imagePath
  }

  /**
   * Save one page capture's formula images (#645). They join neither queue, so
   * they never push out a screenshot; the captures before the last two are
   * deleted.
   */
  public async addFormulaImages(
    images: Array<{ data: Buffer; ext: 'jpg' | 'png' | 'webp'; formulas?: [number, number] }>,
  ): Promise<string[]> {
    const dir = this.view === 'queue' ? this.screenshotDir : this.extraScreenshotDir
    const paths: string[] = []
    try {
      for (const image of images) {
        const imagePath = path.join(dir, `${FORMULA_IMAGE_PREFIX}${uuidv4()}.${image.ext}`)
        await fs.promises.writeFile(imagePath, image.data)
        paths.push(imagePath)
        if (image.formulas) this.formulaImageRanges.set(imagePath, image.formulas)
      }
    } catch (error) {
      paths.forEach((p) => this.formulaImageRanges.delete(p))
      await Promise.all(paths.map((p) => fs.promises.unlink(p).catch(() => {})))
      throw error
    }
    this.formulaImageCaptures.push(paths)
    const removed = this.formulaImageCaptures.splice(0, Math.max(0, this.formulaImageCaptures.length - this.MAX_FORMULA_IMAGE_CAPTURES)).flat()
    removed.forEach((p) => this.formulaImageRanges.delete(p))
    await Promise.all(removed.map((p) => fs.promises.unlink(p).catch(() => {})))
    return paths
  }

  /** The first and last formula number a formula image shows, if known. */
  public formulaRangeOf(imagePath: string): [number, number] | undefined {
    return this.formulaImageRanges.get(imagePath)
  }

  public getView(): "queue" | "solutions" {
    return this.view
  }

  public setView(view: "queue" | "solutions"): void {
    this.view = view
  }

  public getScreenshotQueue(): string[] {
    return this.screenshotQueue
  }

  public getExtraScreenshotQueue(): string[] {
    return this.extraScreenshotQueue
  }

  /** A picture made from a queued one: it goes when the queues do. */
  public noteDerivedImage(imagePath: string): void {
    this.derivedImages.push(imagePath)
  }

  /**
   * Empty the queues and delete their files. Synchronous: at quit and at
   * "Restart now" the process can be gone before an asynchronous delete ran.
   */
  public clearQueues(): void {
    const files = [...this.screenshotQueue, ...this.extraScreenshotQueue, ...this.formulaImageCaptures.flat(), ...this.derivedImages]
    this.screenshotQueue = []
    this.extraScreenshotQueue = []
    this.formulaImageCaptures = []
    this.formulaImageRanges.clear()
    this.derivedImages = []
    deletePicturesNow(files)
  }

  /** Screenshots an earlier run could not delete (a crash, a forced quit). Run once per launch. */
  public async removeLeftovers(): Promise<number> {
    let removed = 0
    for (const dir of this.getScreenshotDirectories()) removed += await removeLeftoverPictures(dir)
    return removed
  }

  /**
   * THUMBNAIL for on-screen display only (code review 2026-08-19).
   *
   * This used to return the full-resolution PNG as a base64 data URL. A retina
   * capture is several MB, base64 adds ~33%, the overlay keeps up to 5 per
   * message, and `messages` is an uncapped, unvirtualized list whose <img>
   * elements all stay mounted — so a long session accumulated hundreds of MB of
   * data-URL strings in the crash-sensitive overlay renderer for pixels nobody
   * views at more than a couple hundred CSS px.
   *
   * The model is NEVER fed this string: every send path passes the file PATH
   * (`currentAttachments.map(s => s.path)`), so downscaling here costs no answer
   * quality. Bounded long edge + JPEG, matching ImageOptimizer's conventions.
   * If sharp is unavailable (packaged-build native-module edge cases), falls
   * back to the original full-resolution encoding rather than losing the
   * preview.
   */
  public async getImagePreview(filepath: string): Promise<string> {
    const maxRetries = 20
    const delay = 250 // 5s total wait time
    const PREVIEW_MAX_LONG_EDGE_PX = 480
    const PREVIEW_QUALITY = 70

    for (let i = 0; i < maxRetries; i++) {
      try {
        if (fs.existsSync(filepath)) {
          // Double check file size is > 0
          const stats = await fs.promises.stat(filepath)
          if (stats.size > 0) {
            const data = await fs.promises.readFile(filepath)
            try {
              const thumb = await sharp(data)
                .rotate()
                .resize({
                  width: PREVIEW_MAX_LONG_EDGE_PX,
                  height: PREVIEW_MAX_LONG_EDGE_PX,
                  fit: 'inside',
                  withoutEnlargement: true,
                })
                .jpeg({ quality: PREVIEW_QUALITY })
                .toBuffer()
              return `data:image/jpeg;base64,${thumb.toString("base64")}`
            } catch (thumbErr: any) {
              console.warn('[ScreenshotHelper] preview downscale unavailable, using full-resolution preview:', thumbErr?.message)
              return `data:image/png;base64,${data.toString("base64")}`
            }
          }
        }
      } catch (error) {
        // console.log(`[ScreenshotHelper] Retry ${i + 1}/${maxRetries} failed:`, error)
      }
      // Wait for file system
      await new Promise((resolve) => setTimeout(resolve, delay))
    }

    throw new Error(`Failed to read screenshot after ${maxRetries} retries (${maxRetries * delay}ms): ${filepath}`)
  }

  /** The folders this helper writes screenshots to; nothing else may be deleted. */
  public getScreenshotDirectories(): string[] {
    return [this.screenshotDir, this.extraScreenshotDir]
  }

  public async deleteScreenshot(
    path: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isDeletableScreenshotPath(path, this.getScreenshotDirectories(), process.platform)) {
      console.warn('[ScreenshotHelper] deleteScreenshot: path is not a screenshot, refused')
      return { success: false, error: 'Path not allowed' }
    }
    // Off the queue first: a file that could not be deleted (on Windows a scanner
    // may hold it) stayed there, and the next Code hint sent the removed picture.
    this.formulaImageCaptures = this.formulaImageCaptures.map((paths) => paths.filter((p) => p !== path))
    this.formulaImageRanges.delete(path)
    if (this.view === "queue") {
      this.screenshotQueue = this.screenshotQueue.filter(
        (filePath) => filePath !== path
      )
    } else {
      this.extraScreenshotQueue = this.extraScreenshotQueue.filter(
        (filePath) => filePath !== path
      )
    }
    try {
      await throughLock(() => fs.promises.unlink(path))
      return { success: true }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[ScreenshotHelper] deleteScreenshot failed:', msg);
      return { success: false, error: msg };
    }
  }
}
