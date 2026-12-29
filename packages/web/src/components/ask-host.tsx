import { lazy } from "react"
import { usePendingAsk } from "@/lib/ask"
import { LazyConfirmation } from "@/routes/todos/lazy-confirmation"

// Drawn only when something is asked, so it loads when the page is idle, not with the first screen.
const load = () => import("./ask-dialog")
const AskDialog = lazy(load)
const preload = () => void load().catch(() => {})

/** Where `lib/ask.ts`'s questions are asked, mounted once per app. */
export function AskHost() {
  return (
    <LazyConfirmation
      request={usePendingAsk()}
      Dialog={AskDialog}
      preload={preload}
      what="The dialog"
      testId="ask-loading"
    />
  )
}
