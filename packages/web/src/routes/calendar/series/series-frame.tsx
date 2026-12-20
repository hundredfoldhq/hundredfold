import { useContext, useEffect, useRef } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Repeat } from "@/components/ui/icon"
import { RAIL_FOLD_WIDTH, usePaneWidth } from "@/routes/todos/task-page/use-pane-width"
import { HeldFormContext, useHeld } from "../editors/calendar-dialog"

/** The Todo page's own columns, with its rail's width. */
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_260px] gap-x-9"

/** The dialog's box and the insets of its three parts, in the middle of a window and as a phone's sheet. */
const DESKTOP = {
  placement: "center", box: "h-[min(860px,calc(100dvh-2rem))] p-0 sm:max-w-[min(1000px,calc(100%-2rem))]",
  head: "px-8 pb-1 pt-5", body: "px-8 pb-8", foot: "px-8 py-3.5",
} as const
const PHONE = {
  placement: "sheet-bottom", box: "h-[92dvh] max-h-[92dvh] px-0 pb-0",
  head: "px-4 pb-1 pt-2", body: "px-4 pb-6", foot: "px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3",
} as const

/**
 * What a repeating Todo is edited in: the Todo page's layout (task-page.tsx), in a dialog over the calendar. Its name and text on the
 * left, its rail on the right; in a narrow window or on a phone the rail is between the two, as it is there. Once something in it has
 * been changed a press outside leaves it open: only Escape, its × and Cancel close it.
 */
export function SeriesFrame({ title, sheet, changed, onClose, name, rail, foot, children }: {
  title: string
  sheet: boolean
  changed: boolean
  onClose: () => void
  /** What is first on every width: what it is called. */
  name: React.ReactNode
  rail: React.ReactNode
  foot: React.ReactNode
  children: React.ReactNode
}) {
  useHeld(changed)
  const form = useContext(HeldFormContext)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (form) form.focus = () => body.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true })
  }, [form])
  const [pane, width] = usePaneWidth()
  const look = sheet ? PHONE : DESKTOP
  const narrow = sheet || (width !== null && width < RAIL_FOLD_WIDTH)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        placement={look.placement}
        dismissable={!changed}
        data-testid="series-view"
        className={`cal flex flex-col gap-0 overflow-hidden ${look.box}`}
      >
        <header className={`flex flex-none items-center gap-1.5 text-[var(--text-tertiary)] ${look.head}`}>
          <Repeat size={13} aria-hidden className="flex-none" />
          <DialogTitle className="text-[13px] font-medium leading-5">{title}</DialogTitle>
        </header>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-scrollable>
          <div ref={pane} data-testid="series-grid" className={`${look.body} pt-1 ${narrow ? "flex flex-col gap-4" : COLUMNS}`}>
            <main className="min-w-0">
              {name}
              {narrow && <div className="mt-4">{rail}</div>}
              {children}
            </main>
            {!narrow && <div className="min-w-0 pt-1">{rail}</div>}
          </div>
        </div>
        <div className={`flex flex-none flex-wrap items-start justify-between gap-2 border-t border-[var(--separator)] ${look.foot}`}>{foot}</div>
      </DialogContent>
    </Dialog>
  )
}
