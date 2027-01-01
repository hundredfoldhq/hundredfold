/** Sees a new frame through until its page says that it is ready. */

/** How long a new frame has to have the app's page. */
export const FIRST_MS = 10_000
/** How long one that has loaded, without saying that it is ready, is left before it is put in again, each time. */
export const AGAIN_MS = [250, 1000]

/** A timer that is set anew each time. */
export function oneTimer() {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => clearTimeout(timer)
  return {
    stop,
    set(ms: number, then: () => void): void {
      stop()
      timer = setTimeout(then, ms)
    },
  }
}

/** Puts a new frame in again, twice at most. Nothing is lost by it, as no app has begun in one that never said it was ready. */
export function retries(again: () => void) {
  const timer = oneTimer()
  let tries = 0
  return {
    stop: timer.stop,
    afresh(): void {
      timer.stop()
      tries = 0
    },
    next(): void {
      if (tries === AGAIN_MS.length) return timer.stop()
      timer.set(AGAIN_MS[tries]!, again)
      tries += 1
    },
  }
}

/** Gives a frame so long, and then gives it up. A window out of sight runs its timers late, and its frames later still. */
export function patience<Reason>(lost: (reason: Reason) => void) {
  const timer = oneTimer()
  const wait = (ms: number, reason: Reason) => timer.set(ms, () => (document.hidden ? wait(ms, reason) : lost(reason)))
  return { wait, stop: timer.stop }
}

/**
 * Watches a frame that stays on its page. One that was moved is a new one, with a window of its own, and is seen through as at
 * first. A load of the window that said it was ready is nothing new: WebKit tells of one it has refused.
 */
export function watchStart(frame: HTMLIFrameElement, { again, lost }: { again(): void; lost(): void }) {
  const { wait, stop } = patience(lost)
  const retry = retries(again)
  let waiting = false
  let ready: Window | null = null
  const begin = () => {
    waiting = true
    wait(FIRST_MS, undefined)
  }
  const loaded = () => {
    if (frame.contentWindow === ready) return
    if (!waiting) begin()
    retry.next()
  }
  frame.addEventListener('load', loaded)
  begin()
  return {
    ready(): void {
      ready = frame.contentWindow
      waiting = false
      stop()
      retry.afresh()
    },
    stop(): void {
      frame.removeEventListener('load', loaded)
      stop()
      retry.stop()
    },
  }
}
