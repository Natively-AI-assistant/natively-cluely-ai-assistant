/**
 * A second launch ("second-instance") shows the running app's window, and
 * never builds the app's state itself.
 *
 * Why (2026-12-22, Windows start-up telemetry): on Windows the event can fire
 * in the middle of whatever the main thread is doing. The second launch sends
 * the first a WM_COPYDATA message. Once the app is ready, Electron emits
 * 'second-instance' right inside the window procedure that receives it
 * (shell/browser/api/electron_api_app.cc, NotificationCallbackWrapper: "if
 * (Browser::Get()->is_ready()) callback.Run(...)"). Windows delivers a sent
 * message whenever the thread pumps, and a synchronous call that creates a
 * window or talks to the taskbar is enough. That includes the AppState
 * constructor, which builds the hidden screenshot window. The old handler
 * called AppState.getInstance() there. With the singleton still empty, it built a
 * second AppState inside the first one. The first then failed at its own
 * keybind setup ("Attempted to register a second handler for
 * 'keybinds:get-all'") and the launch died with no window and no message:
 * the most common Windows start-up failure in the 3.3.x run telemetry. On
 * macOS the notification arrives on a socket and is posted as its own task,
 * so it never nests there; the gate behaves the same on both.
 *
 * So the handler only notes the request and returns. The window is shown from
 * a fresh task (`defer`, setImmediate in main.ts). Showing waits until
 * start-up has created the window (`onStartupWindowCreated`), and it reads the
 * state with a peek that never constructs.
 */

export interface SecondInstanceTarget {
  centerAndShowWindow(): void;
}

export interface SecondInstanceGateDeps {
  /** Read the app state without creating it (AppState.peekInstance). */
  peek: () => SecondInstanceTarget | null;
  /** Run `fn` from a fresh task, never inside the current call stack. */
  defer: (fn: () => void) => void;
  /** Where a failed show is reported. */
  onError?: (err: unknown) => void;
}

export interface SecondInstanceGate {
  /** The 'second-instance' handler. Safe to call re-entrantly at any point. */
  onSecondInstance(): void;
  /** Start-up has created the window: a request waiting for it is shown now. */
  onStartupWindowCreated(): void;
  /** For tests and logs: a request is waiting to be shown. */
  isPending(): boolean;
}

export function createSecondInstanceGate(deps: SecondInstanceGateDeps): SecondInstanceGate {
  let pending = false;
  let windowCreated = false;

  const showIfPossible = (): void => {
    if (!pending || !windowCreated) return;
    const target = deps.peek();
    if (!target) return;
    pending = false;
    try {
      target.centerAndShowWindow();
    } catch (err) {
      deps.onError?.(err);
    }
  };

  return {
    onSecondInstance(): void {
      pending = true;
      deps.defer(showIfPossible);
    },
    onStartupWindowCreated(): void {
      windowCreated = true;
      deps.defer(showIfPossible);
    },
    isPending(): boolean {
      return pending;
    },
  };
}
