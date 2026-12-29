import { lazy, useEffect } from "react"
import { useLocation } from "react-router-dom"
import { cancelAsk, cancelUndrawnAsk, usePendingAsk } from "@/lib/ask"
import { LazyConfirmation } from "@/routes/todos/lazy-confirmation"

// Drawn only when something is asked, so it loads when the page is idle, not with the first screen.
const load = () => import("./ask-dialog")
const AskDialog = lazy(load)
const preload = () => void load().catch(() => {})

/** "Delete this session?" means the one that was showing: after Back, or any move to another address, its yes
 *  would act on something off screen. */
function useCancelOnNavigation() {
  const { pathname, search } = useLocation()
  useEffect(() => cancelAsk, [pathname, search])
}

/** While the box's code loads nothing asks for an answer, so whoever presses or types has gone on with something
 *  else. A held key repeats without a new press, so the one that asked does not take its own question back. */
function useCancelOnInputBeforeDrawn(asking: boolean) {
  useEffect(() => {
    if (!asking) return
    const onKey = (event: KeyboardEvent) => { if (!event.repeat) cancelUndrawnAsk() }
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("pointerdown", cancelUndrawnAsk, true)
    return () => {
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("pointerdown", cancelUndrawnAsk, true)
    }
  }, [asking])
}

/** Where `lib/ask.ts`'s questions are asked, mounted once per app, inside its router. */
export function AskHost() {
  const request = usePendingAsk()
  useCancelOnNavigation()
  useCancelOnInputBeforeDrawn(request !== null)
  return (
    <LazyConfirmation
      request={request}
      Dialog={AskDialog}
      preload={preload}
      what="The dialog"
      testId="ask-loading"
    />
  )
}
