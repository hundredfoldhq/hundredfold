import { lazy } from "react"
import { usePendingCascadeClose } from "@/lib/cascade-close-confirm"
import { LazyConfirmation } from "./lazy-confirmation"

// The dialog is only ever drawn when a close is asked about, so it loads when the page is idle, not with the first screen.
const load = () => import("./cascade-close-dialog")
const CascadeCloseDialog = lazy(load)
const preload = () => void load().catch(() => {})

/** The one confirmation for a close that takes a Todo's open sub-Todos with it, mounted once per app. */
export function CascadeCloseHost() {
  return (
    <LazyConfirmation
      request={usePendingCascadeClose()}
      Dialog={CascadeCloseDialog}
      preload={preload}
      what="The close confirmation"
      testId="cascade-close-loading"
    />
  )
}
