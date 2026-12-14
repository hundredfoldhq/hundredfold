import { useEffect } from "react"
import { cn } from "@/lib/utils"
import { DialogLoadBoundary, DialogLoadingScrim } from "./dialog-loading"

/* The parts a lazily loaded dialog (the quick-capture bar, the new-Todo dialog, the filter sheet, the sprint planner)
 * shares: the dialog's loading mode (`dialog-loading.tsx`) under the names its callers use. Each is a separate chunk
 * that loads when the page is idle and when the button that opens it is hovered, focused or touched, so a press
 * normally finds it loaded. A press before that still works: the dialog's inert scrim stands in until the chunk
 * lands, and if the chunk cannot be fetched the scrim is taken down and the caller is told. */

/** Calls `preload` once the page has settled, so the first press finds the chunk loaded. */
export function useIdlePreload(preload: () => void): void {
  useEffect(() => {
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(preload)
      return () => cancelIdleCallback(handle)
    }
    const timer = window.setTimeout(preload, 1500)
    return () => window.clearTimeout(timer)
  }, [preload])
}

/** The dialog's loading scrim. Clear from `md` up, where these dialogs keep the page behind them in view. */
export function LoadingScrim({ testId, className }: { testId: string; className?: string }) {
  return <DialogLoadingScrim testId={testId} className={cn("md:bg-transparent", className)} />
}

/** The dialog's load boundary: reports under `what` ("Quick capture", "The filter sheet") and calls `onFailed` once. */
export const LoadBoundary = DialogLoadBoundary
