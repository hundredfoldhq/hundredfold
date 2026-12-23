import { useEffect, useId, useState, type ReactNode } from "react"
import { ChevronRight } from "@/components/ui/icon"
import { Slot } from "@/contrib/slot"
import { AREAS } from "@/contrib/types"
import { BodyEditor } from "./body-editor"

/* What sits between a Todo's chips and its tab row (spec 014 FR-040, D11): the folded properties on
 * a narrow pane or phone, the description in full, then any contributed sections. It stays put
 * whichever tab is selected. */

/** Whether the folded properties are open, per Todo. A chip that opens a picker opens them, since
 *  that picker is drawn on its row in the rail, and collapsing them closes it: left open with no row
 *  to draw on, it would swallow the next chip's click. `pickerOpen` is false unless the rail is
 *  folded and its pickers are drawn in it (a phone uses a sheet). */
export function useFoldedProperties(id: string | null, pickerOpen: boolean, closePicker: () => void) {
  const [openFor, setOpenFor] = useState<string | null>(null)
  const open = openFor !== null && openFor === id
  useEffect(() => {
    if (pickerOpen) setOpenFor(id)
  }, [pickerOpen, id])
  const toggle = () => {
    if (open) closePicker()
    setOpenFor(open ? null : id)
  }
  return { open, toggle }
}

export function FoldedProperties({ open, onToggle, mobile, children }: {
  open: boolean
  onToggle: () => void
  mobile: boolean
  children: ReactNode
}) {
  const panelId = useId()
  return (
    <div className="mt-3">
      <button
        type="button"
        data-testid="task-properties-toggle"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
        className={`focus-outline -mx-2 flex items-center gap-1.5 rounded-full px-2 text-[12px] font-semibold text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)] ${mobile ? "min-h-11" : "min-h-[34px]"}`}
      >
        <ChevronRight size={11} aria-hidden className={`transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        All properties
      </button>
      {open && <div id={panelId} className="mt-1">{children}</div>}
    </div>
  )
}

export function TaskDescription({ todoId, body, editable, isDark, onCommit, onDraft, onEditingChange, contributed }: {
  todoId: string
  body: string | null
  editable: boolean
  isDark: boolean
  onCommit: (markdown: string) => void
  /** Told of the text as it is typed, for a form that is saved by a button of its own. */
  onDraft?: (markdown: string) => void
  /** Told while the description's editor is open, so nothing is left covering what is typed. */
  onEditingChange?: (editing: boolean) => void
  /** Whether contributed sections follow the description (the route's page, not a Todo tab). */
  contributed: boolean
}) {
  return (
    <>
      <div
        className="-mx-2 mt-4 rounded-[10px] px-2 py-1.5 transition-colors hover:bg-[var(--fill-quaternary)] focus-within:bg-[var(--fill-quaternary)]"
        data-testid="task-body"
      >
        {/* Keyed by Todo: an editor left open must never carry one Todo's text onto the next. */}
        <BodyEditor key={todoId} body={body} editable={editable} isDark={isDark} onCommit={onCommit} onDraft={onDraft} onEditingChange={onEditingChange} />
      </div>
      {/* Contributed sections close the document, after the app's own. */}
      {contributed && <Slot area={AREAS.todoDetailSections} variant="pane" className="mt-8 flex flex-col gap-4" />}
    </>
  )
}
