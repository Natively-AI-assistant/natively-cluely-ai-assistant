// What a window sends when its code fails (2026-12-17, plan C3): the window's
// global handlers (src/main.tsx) and the React error boundary
// (components/ErrorBoundary.tsx) call reportRendererError; it goes to main over
// window.electronAPI.logErrorToMain, where telemetry/rendererErrorsCore.mjs reads
// it as untrusted and sends renderer_error (at most 10 a launch, never content).
//
// Here: plain strings only, capped before IPC; a thrown value that is not an
// Error sends its type and no text (`throw "…"` or a rejected string would be
// the content itself); the same error once; at most RENDERER_SEND_MAX a page.
//
// No loop: an error raised while reporting is not reported (the busy flag), an
// error whose stack runs through this file is never sent, and nothing here
// throws into the page.

export const RENDERER_SEND_MAX = 10
const LIMITS = { message: 2000, stack: 16_384, componentStack: 4096 }
const OWN_FILE = /rendererErrorReport\.m?[jt]s/
// The browser's own notice, not an error of our code: harmless and very common.
const BROWSER_NOTICE = /^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/

const text = (v, max, fromEnd = false) => {
  if (typeof v !== 'string') return ''
  if (v.length <= max) return v
  return fromEnd ? v.slice(-max) : v.slice(0, max)
}

function payloadOf(source, err, extra) {
  if (err instanceof Error) {
    let name = ''
    let message = ''
    let stack = ''
    try { name = text(err.name, 60) } catch { /* a getter that throws */ }
    try { message = text(err.message, LIMITS.message) } catch { /* idem */ }
    try { stack = text(err.stack, LIMITS.stack, true) } catch { /* idem */ }
    return { source, name: name || 'Error', message, stack, componentStack: text(extra?.componentStack, LIMITS.componentStack) }
  }
  // window.onerror with no error object (a script error): the browser's message.
  if (err == null && typeof extra?.message === 'string') {
    return { source, name: 'Error', message: text(extra.message, LIMITS.message), stack: '', componentStack: '' }
  }
  return { source, name: err === null ? 'null' : typeof err, message: '', stack: '', componentStack: text(extra?.componentStack, LIMITS.componentStack) }
}

/**
 * A reporter that hands each payload to `send`.
 * @param {{ send: (payload: { source: string, name: string, message: string, stack: string, componentStack: string }) => void, max?: number }} deps
 */
export function createRendererErrorReport({ send, max = RENDERER_SEND_MAX }) {
  let busy = false
  const seen = new Set()
  return function report(source, err, extra) {
    if (busy || seen.size >= max) return
    busy = true
    try {
      const payload = payloadOf(source, err, extra)
      if (OWN_FILE.test(payload.stack) || BROWSER_NOTICE.test(payload.message)) return
      const key = `${payload.name}\u0000${payload.message}`
      if (seen.has(key)) return
      seen.add(key)
      send(payload)
    } catch {
      /* reporting never throws into the page */
    } finally {
      busy = false
    }
  }
}

/** This window's reporter: to main through the preload, when there is one. */
export const reportRendererError = createRendererErrorReport({
  send: (payload) => { globalThis.window?.electronAPI?.logErrorToMain?.(payload) },
})
