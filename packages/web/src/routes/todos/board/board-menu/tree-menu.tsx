import { useCallback, useRef, type RefObject } from "react"
import { AnchoredPopover } from "@/components/ui/popover"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { X } from "@/components/ui/icon"
import { useIsBoardMobile } from "../phone-board"
import { BoardTree, type BoardTreeProps } from "./board-tree"

/* Where the tree stands: a popover under the title, or on a phone a sheet. */
export default function TreeMenu({ anchor, ...props }: BoardTreeProps & { anchor: RefObject<HTMLButtonElement | null> }) {
  const phone = useIsBoardMobile()
  const { onClose } = props
  const back = useRef(true)
  // A press on the title is its own toggle, so it does not count as a press outside.
  const holds = useCallback((target?: Element | Node) => !!target && !!anchor.current?.contains(target), [anchor])
  /** Closed without going anywhere: focus returns to the title. */
  const dismiss = useCallback(() => {
    onClose()
    if (back.current) requestAnimationFrame(() => anchor.current?.focus())
  }, [onClose, anchor])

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
      holds={holds}
      side="bottom"
      align="start"
      aria-label="Boards and projects"
      className="flex max-h-[min(640px,calc(100vh-120px))] w-[min(372px,calc(100vw-24px))] flex-col rounded-[var(--radius-xl)] p-1.5"
    >
      <BoardTree {...props} />
    </AnchoredPopover>
  )
}
