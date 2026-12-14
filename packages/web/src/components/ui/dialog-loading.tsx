import * as React from "react"

import { cn } from "@/lib/utils"
import { reportLoadFailure } from "@/lib/report-load-failure"

/* The dialog's loading mode: what stands in while a dialog's code is fetched, and what happens when it cannot be.
 * The dialog uses it for its own React Aria half (`dialog-content.tsx`); a dialog that is a chunk of its own (the
 * quick-capture bar, the new-Todo dialog, the sub-board) uses it through `lazy-overlay.tsx`. */

/** Stands where the box will be: the scrim, which takes no press, so the page behind keeps working. */
export function DialogLoadingScrim({ className, testId }: { className?: string; testId?: string }) {
  return (
    <div
      aria-hidden
      data-slot="dialog-loading"
      data-testid={testId}
      className={cn("pointer-events-none fixed inset-0 z-50 bg-[var(--scrim)] motion-safe:animate-overlay-in", className)}
    />
  )
}

/** When the code it waits for throws (a stale chunk after a deploy, or offline): says so on the app's notice surface,
 *  under `what` ("The dialog", "The filter sheet"), and tells the caller, once, so it can close the dialog. */
export class DialogLoadBoundary extends React.Component<
  { what: string; onFailed: () => void; children?: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch() {
    reportLoadFailure(this.props.what)
    this.props.onFailed()
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}
