import { useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { usePendingPrivateMove } from "@/lib/private-board-move-confirm"

/** The one confirmation for a move that takes a Todo off a private board, mounted once per app. */
export function PrivateBoardMoveHost() {
  const request = usePendingPrivateMove()
  // The host unmounting with a question unanswered is a Cancel: nobody is left to answer it.
  const latest = useRef(request)
  useEffect(() => { latest.current = request }, [request])
  useEffect(() => () => latest.current?.settle(false), [])
  const settle = (confirmed: boolean) => request?.settle(confirmed)

  return (
    <Dialog open={!!request} onOpenChange={(next) => { if (!next) settle(false) }}>
      <DialogContent
        className="border-0"
        // Over the phone's parent picker, which stays open while the move is asked about (overlay-layers.ts).
        overlayClassName="z-[120] bg-[var(--scrim)]"
        showCloseButton={false}
        role="alertdialog"
        dismissable={false}
        data-testid="private-move-dialog"
      >
        <DialogTitle>Move this Todo off its private board?</DialogTitle>
        <DialogDescription>
          People who cannot read the private board would be able to read this Todo, its sub-Todos and their comments.
          Only the board&apos;s owner can do this.
        </DialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" className="max-[700px]:min-h-11" autoFocus onClick={() => settle(false)} data-testid="private-move-cancel">
            Keep it private
          </Button>
          <Button variant="destructive-soft" size="sm" className="max-[700px]:min-h-11" onClick={() => settle(true)} data-testid="private-move-confirm">
            Move anyway
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
