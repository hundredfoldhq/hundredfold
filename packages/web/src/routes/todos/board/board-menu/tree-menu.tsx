import { useCallback, useEffect, useRef, type RefObject } from "react"
import { AnchoredPopover } from "@/components/ui/popover"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { X } from "@/components/ui/icon"
import { useIsBoardMobile } from "../phone-board"
import { BoardTree, type BoardTreeProps } from "./board-tree"

/* Where the tree stands: a popover under the title, or on a phone a sheet. */

/** Whether Escape is being pressed at this moment. */
function useEscaping(): RefObject<boolean> {
  const escaping = useRef(false)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      escaping.current = true
      setTimeout(() => { escaping.current = false })
    }
    document.addEventListener("keydown", onKeyDown, true)
    return () => document.removeEventListener("keydown", onKeyDown, true)
  }, [])
  return escaping
}

export default function TreeMenu({ anchor, ...props }: BoardTreeProps & { anchor: RefObject<HTMLButtonElement | null> }) {
  const phone = useIsBoardMobile()
  const { onClose } = props
  const escaping = useEscaping()
  /** Closed without going anywhere. Focus returns to the title from the sheet and on Escape; a press elsewhere keeps
   *  the focus it made. */
  const dismiss = useCallback(() => {
    const back = phone || escaping.current
    onClose()
    if (back) requestAnimationFrame(() => anchor.current?.focus())
  }, [phone, escaping, onClose, anchor])

  if (phone) {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) dismiss() }}>
        <DialogContent
          aria-label="Boards and projects"
          data-testid="board-tree-sheet"
          placement="sheet-bottom"
          showCloseButton={false}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="max-h-[85dvh] gap-0 overflow-hidden px-2 pb-[max(8px,env(safe-area-inset-bottom))]"
        >
          <div className="flex min-h-11 items-center gap-1 px-2">
            <h2 className="min-w-0 flex-1 text-[length:var(--text-headline)] font-semibold text-[var(--text-primary)]">Boards and projects</h2>
            <button type="button" aria-label="Close boards and projects" onClick={dismiss} className="focus-outline grid min-h-11 min-w-11 place-items-center rounded-full text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)]">
              <X size={16} aria-hidden />
            </button>
          </div>
          <BoardTree {...props} touch />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <AnchoredPopover
      anchor={anchor}
      onClose={dismiss}
      toggledByAnchor
      side="bottom"
      align="start"
      aria-label="Boards and projects"
      className="flex max-h-[min(640px,calc(100vh-120px))] w-[min(372px,calc(100vw-24px))] flex-col rounded-[var(--radius-xl)] p-1.5"
    >
      <BoardTree {...props} />
    </AnchoredPopover>
  )
}
