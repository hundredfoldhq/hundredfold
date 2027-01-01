/**
 * Watches over the page in a browser's frame: it shows the app's own page, or nothing. The page says when it is going, and every
 * page that loads says at once that it is ready, if it is the app's. One that only starts again is back in time.
 */

/** How long a frame whose page went has to have the app's page again. */
export const BACK_MS = 2000
/** How long a new frame has to have it. */
export const FIRST_MS = 10_000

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
  /** `late`: it never came. `left`: it went, and another is there perhaps. */
  lost(reason: 'late' | 'left'): void
}

export function watchPage({ show, ask, lost }: WatchDeps): PageWatch {
  let timer: ReturnType<typeof setTimeout> | undefined
  let came = false
  /** Pages that loaded, less those that said they are the app's. */
  let unknown = 0
  const wait = (ms: number, then: () => void) => {
    clearTimeout(timer)
    // A window out of sight runs its timers late, and its frames later still.
    timer = setTimeout(() => (document.hidden ? wait(ms, then) : then()), ms)
  }
  const away = () => {
    show(false)
    wait(came ? BACK_MS : FIRST_MS, () => lost(came ? 'left' : 'late'))
  }
  const back = () => {
    clearTimeout(timer)
    show(true)
  }
  const known = () => {
    unknown -= 1
    if (unknown <= 0) back()
  }
  return {
    awaited() {
      unknown = 0
      away()
    },
    ready() {
      came = true
      known()
    },
    loaded() {
      unknown += 1
      if (unknown <= 0) return
      away()
      ask()
    },
    gone: away,
    here() {
      if (unknown > 0) known()
    },
    stop: () => clearTimeout(timer),
  }
}

/** An installed app's own policy keeps its frames on the page they were given. */
export const noWatch: PageWatch = { awaited() {}, ready() {}, loaded() {}, gone() {}, here() {}, stop() {} }
