import { lazy } from "react"
import { usePendingPrivateMove } from "@/lib/private-board-move-confirm"
import { LazyConfirmation } from "./lazy-confirmation"

// The dialog is only ever drawn when a move is refused, so it loads when the page is idle, not with the first screen.
const load = () => import("./private-board-move-dialog")
const PrivateBoardMoveDialog = lazy(load)
const preload = () => void load().catch(() => {})

/** The one confirmation for a move that takes a Todo off a private board, mounted once per app. */
export function PrivateBoardMoveHost() {
  return (
    <LazyConfirmation
      request={usePendingPrivateMove()}
      Dialog={PrivateBoardMoveDialog}
      preload={preload}
      what="The move confirmation"
      testId="private-move-loading"
    />
  )
}
