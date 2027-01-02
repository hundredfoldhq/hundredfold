/** What dashboard.ts puts on its window, for the browser test that drives it (e2e/app-frame). It imports nothing, so that test can read it. */
export interface FramePage {
  /** What the apps, their frames and the dashboard have said, in order. */
  said: string[]
  /** Sends the app called `name` a message, as another page's script could. */
  tell(name: string, message: unknown): void
  /** Gives the app called `name` the focus, as the dashboard does when its palette closes. */
  give(name: string): void
}

declare global {
  interface Window {
    framePage: FramePage
  }
}
