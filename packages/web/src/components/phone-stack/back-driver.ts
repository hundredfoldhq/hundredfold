/*
 * What Android's Back drives the stage through. It has the shape of `window.__HUNDREDFOLD_BACK__`
 * (specs/025-phone-screens/design.md, "Android"), which delegates to whichever stage is mounted.
 */

export interface PhoneBackDriver {
  /** False: nothing to slide. */
  start(edge: 'left' | 'right'): boolean
  /** 0 to 1; `x` in CSS px, NaN with no finger. */
  progress(fraction: number, x: number): void
  cancel(): void
  /** True: the page took it. */
  commit(): boolean
}

/** What else can be asked of the mounted stage, from outside its screens. */
export interface PhoneStageHandle extends PhoneBackDriver {
  /** A link or a notification: its screen is pushed, and nothing moves if it is already on top. */
  openOutside(path: string): void
  /** What the screens with this view show was deleted. */
  goneView(view: string): void
}

let mounted: PhoneStageHandle | null = null

/** The mounted stage, or null where there is no stack. */
export function phoneStage(): PhoneStageHandle | null {
  return mounted
}

/** The mounted stage's driver, or null where there is no stack. */
export function phoneBackDriver(): PhoneBackDriver | null {
  return mounted
}

/** Returns the function that takes it down again. */
export function mountPhoneBackDriver(driver: PhoneStageHandle): () => void {
  mounted = driver
  return () => {
    if (mounted === driver) mounted = null
  }
}
