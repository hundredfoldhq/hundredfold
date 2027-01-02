/**
 * The page's side of the Android app's Back gesture. The activity calls `window.__HUNDREDFOLD_BACK__` as the
 * gesture happens and asks it first on Back (specs/025-phone-screens/design.md, "Android"). With no such
 * object on the page, Back does what the activity does by itself.
 */

export type AndroidBackEdge = "left" | "right"

export interface AndroidBackHandlers {
  /** A gesture began at `edge`. `false`: there is nothing to slide, so no progress or cancel follows. */
  start(edge: AndroidBackEdge): boolean
  /** `fraction` is 0 to 1. `x` is the finger's place in CSS px, `NaN` with no finger. */
  progress(fraction: number, x: number): void
  /** The gesture was let go: put the screen back. */
  cancel(): void
  /** Back. `true`: the page took it. `false`: the activity steps the history or leaves the app. */
  commit(): boolean
}

declare global {
  interface Window { __HUNDREDFOLD_BACK__?: AndroidBackHandlers }
}

/**
 * Puts the handlers where the activity looks for them, and returns the function that takes them away again.
 * `progress` and `cancel` reach them only during a gesture their `start` accepted, so a frame that arrives
 * after the gesture ended does nothing. A gesture still under way when they are taken away or replaced is
 * cancelled, so no screen is left half slid.
 */
export function installAndroidBack(handlers: AndroidBackHandlers): () => void {
  let sliding = false
  const installed: AndroidBackHandlers = {
    start(edge) {
      sliding = handlers.start(edge)
      return sliding
    },
    progress(fraction, x) {
      if (sliding) handlers.progress(fraction, x)
    },
    cancel() {
      if (!sliding) return
      sliding = false
      handlers.cancel()
    },
    commit() {
      sliding = false
      return handlers.commit()
    },
  }
  window.__HUNDREDFOLD_BACK__?.cancel()
  window.__HUNDREDFOLD_BACK__ = installed
  return () => {
    installed.cancel()
    // A later install owns the name now.
    if (window.__HUNDREDFOLD_BACK__ === installed) delete window.__HUNDREDFOLD_BACK__
  }
}
