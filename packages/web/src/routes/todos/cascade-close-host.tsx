import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { usePendingCascadeClose } from "@/lib/cascade-close-confirm"

// The dialog is only ever drawn when a close is asked about, so it loads then, not with the first screen.
const CascadeCloseDialog = lazy(() => import("./cascade-close-dialog"))

/** The one confirmation for a close that takes a Todo's open sub-Todos with it, mounted once per app. */
export function CascadeCloseHost() {
  const request = usePendingCascadeClose()
  // Once asked, the dialog stays mounted, so it can fade out after the answer.
  const [asked, setAsked] = useState(false)
  if (request && !asked) setAsked(true)
  // The host unmounting with a question unanswered is a Cancel: nobody is left to answer it.
  const latest = useRef(request)
  useEffect(() => { latest.current = request }, [request])
  useEffect(() => () => latest.current?.settle(false), [])
  return asked ? <Suspense fallback={null}><CascadeCloseDialog /></Suspense> : null
}
