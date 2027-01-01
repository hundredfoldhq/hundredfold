/**
 * Watches over the page in a browser's frame: it shows the app's own page, or nothing. The page says when it is going, and every
 * page that loads says at once that it is ready, if it is the app's. One that only starts again is back in time.
 */

/** How long a frame whose page went has to have the app's page again. */
export const BACK_MS = 2000
/** How long a new frame has to have it. One that was moved is as new: it loads all of it again. */
export const FIRST_MS = 10_000
/**
 * How long a new frame that has loaded, without saying that it is ready, is left before it is put in again, and how often. WebKit
 * gives two frames the same load of the page's script, and drops it for both when one of them goes.
 */
export const AGAIN_MS = [250, 1000]

export interface PageWatch {
  /** A new frame is on its way, at first and each time it is put in again. */
  awaited(): void
  ready(): void
  loaded(): void
  gone(): void
  /** The app's page answers that it is still there. */
  here(): void
  stop(): void
}

interface WatchDeps {
  show(shown: boolean): void
  /** Asks the app's page whether it is there. Nobody else hears it. */
  ask(): void
  /** Puts the frame in again, as its page came to nothing. */
  again(): void
  /** `late`: it never came. `left`: it went, and another is there perhaps. */
  lost(reason: 'late' | 'left'): void
}

/** A timer that is set anew each time. */
function oneTimer() {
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
function retries(again: () => void) {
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
function patience(lost: WatchDeps['lost']) {
  const timer = oneTimer()
  const wait = (ms: number, reason: 'late' | 'left') => timer.set(ms, () => (document.hidden ? wait(ms, reason) : lost(reason)))
  return { wait, stop: timer.stop }
}

export function watchPage({ show, ask, again, lost }: WatchDeps): PageWatch {
  const { wait, stop } = patience(lost)
  /** The frame is new, and its page has yet to say that it is ready. */
  let fresh = true
  /** Pages that loaded, less those that said they are the app's. */
  let unknown = 0
  const retry = retries(() => {
    unknown = 0
    again()
  })
  const away = () => {
    show(false)
    wait(BACK_MS, 'left')
  }
  const known = () => {
    unknown -= 1
    if (unknown > 0) return
    stop()
    show(true)
  }
  return {
    awaited() {
      retry.afresh()
      unknown = 0
      fresh = true
      show(false)
      wait(FIRST_MS, 'late')
    },
    ready() {
      retry.stop()
      fresh = false
      known()
    },
    loaded() {
      unknown += 1
      if (unknown <= 0) return
      if (fresh) return retry.next()
      away()
      ask()
    },
    gone: away,
    here() {
      if (unknown > 0) known()
    },
    stop() {
      stop()
      retry.stop()
    },
  }
}

/** For a frame that no browser would show where it is: it is given up at once. */
export function noPlace(lost: () => void): PageWatch {
  const timer = oneTimer()
  return { ...noWatch, awaited: () => timer.set(0, lost), stop: timer.stop }
}

/** An installed app's own policy keeps its frames on the page they were given. */
export const noWatch: PageWatch = { awaited() {}, ready() {}, loaded() {}, gone() {}, here() {}, stop() {} }
