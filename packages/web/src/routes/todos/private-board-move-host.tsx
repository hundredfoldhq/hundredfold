import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { usePendingPrivateMove } from "@/lib/private-board-move-confirm"

// The dialog is only ever drawn when a move is refused, so it loads then, not with the first screen.
const PrivateBoardMoveDialog = lazy(() => import("./private-board-move-dialog"))

/** The one confirmation for a move that takes a Todo off a private board, mounted once per app. */
export function PrivateBoardMoveHost() {
  const request = usePendingPrivateMove()
  // Once asked, the dialog stays mounted, so it can fade out after the answer.
  const [asked, setAsked] = useState(false)
  if (request && !asked) setAsked(true)
  // The host unmounting with a question unanswered is a Cancel: nobody is left to answer it.
  const latest = useRef(request)
  useEffect(() => { latest.current = request }, [request])
  useEffect(() => () => latest.current?.settle(false), [])
  return asked ? <Suspense fallback={null}><PrivateBoardMoveDialog /></Suspense> : null
}
