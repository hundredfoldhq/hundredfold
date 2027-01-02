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

let mounted: PhoneBackDriver | null = null

/** The mounted stage's driver, or null where there is no stack. */
export function phoneBackDriver(): PhoneBackDriver | null {
  return mounted
}

/** Returns the function that takes it down again. */
export function mountPhoneBackDriver(driver: PhoneBackDriver): () => void {
  mounted = driver
  return () => {
    if (mounted === driver) mounted = null
  }
}
