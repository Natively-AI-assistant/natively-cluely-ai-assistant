// The overlay's Active Window Screenshot (#849, review 2026-12-21).
//
// Run like ⌘/Ctrl+H (pendingScreenshots.mjs): the capture is tracked, so a
// send pressed while it is being taken waits for it and takes it along; a
// capture a send took is claimed and not added to the tray a second time. A
// window that cannot be captured comes back from main as `{ error }`, which
// the overlay shows in its capture banner (and expands to show it: collapsed,
// the notice would expire unseen).

/**
 * @template {{ path: string; preview: string }} T
 * @param {{
 *   capture: () => Promise<T | { error: string } | null | undefined>,
 *   pending: import('./pendingScreenshots.mjs').PendingScreenshots<T>,
 *   attach: (shot: T) => void,
 *   failed: (error: string) => void,
 * }} deps
 * @returns {Promise<'attached' | 'claimed' | 'failed' | 'none'>}
 *   Rejects only when the capture call itself rejects.
 */
export async function runActiveWindowShot({ capture, pending, attach, failed }) {
  const result = capture();
  const shot = await pending.track(
    result.then((r) => (r && typeof r === 'object' && 'path' in r && r.path ? r : null)),
  );
  if (shot) {
    // A send pressed while this was capturing already took it along.
    if (pending.claimed(shot.path)) return 'claimed';
    attach(shot);
    return 'attached';
  }
  const r = await result;
  if (r && typeof r === 'object' && 'error' in r) {
    failed(String(r.error));
    return 'failed';
  }
  return 'none';
}
