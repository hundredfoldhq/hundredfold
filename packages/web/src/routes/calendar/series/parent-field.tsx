import { useState } from "react"
import { ChevronDown, CornerDownRight } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { WorkItemCompactWire } from "@/lib/api"
import { ParentPicker } from "../../todos/task-page/parent-rail-row"
import { useTodoById } from "../../todos/use-todos"

/** Sub-Todos nest this many levels below a root, so a Todo at this depth can take none. */
const DEPTH_CAP = 3


/** The field itself: the Todo it names, or none. The popover's trigger hands it its props and ref, which go to the button. */
function ParentButton({ parentId, shown, ...trigger }: React.ComponentProps<"button"> & { parentId: string; shown: string | undefined }) {
  return (
    <button
      {...trigger}
      type="button"
      data-slot="parent-field"
      aria-label={parentId ? `Sub-Todo of ${parentId}${shown ? ` ${shown}` : ""}` : "Sub-Todo of: none"}
      className="input input--primary focus-outline flex h-[34px] w-full min-w-0 items-center gap-2 !px-3 text-left text-[14px] outline-none"
    >
      <CornerDownRight size={14} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      {parentId ? (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex-none text-[11px] text-[var(--text-tertiary)]" style={{ fontFamily: "var(--font-code)" }}>{parentId}</span>
          <span className="min-w-0 truncate">{shown}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">None: its Todos are made on a board</span>
      )}
      <ChevronDown size={12} aria-hidden className="flex-none text-[var(--text-secondary)]" />
    </button>
  )
}

/**
 * "Sub-Todo of": the Todo each occurrence is made under, chosen with the same search the Todo page's Parent row uses. With one
 * chosen the repeat is on that Todo's board. `onChoose` is told the Todo, or null when it is taken off.
 */
export function ParentField({ parentId, title, own, sheet, onChoose }: {
  parentId: string
  /** The Todos the repeat has made: it cannot make its Todos under them, and the list says they are its own. */
  own: ReadonlySet<string>
  /** Its title when the editor already has it (a Todo's page opened the editor, or one was just picked). */
  title?: string
  /** Whether the editor is the phone's sheet, whose rows are taller. */
  sheet: boolean
  onChoose: (parent: { id: string; title: string; board: string } | null) => void
}) {
  const [open, setOpen] = useState(false)
  const known = useTodoById(parentId && title === undefined ? parentId : null).data?.workItem.title
  const pick = (id: string | null, candidate?: WorkItemCompactWire) => {
    setOpen(false)
    onChoose(id && candidate ? { id, title: candidate.title, board: candidate.department ?? "" } : null)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] font-medium text-[var(--text-secondary)]">Sub-Todo of</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><ParentButton parentId={parentId} shown={title ?? known} /></PopoverTrigger>
        <PopoverContent aria-label="Choose the Todo it is a sub-Todo of" className="w-[320px] max-w-[calc(100vw-32px)] p-2">
          <div role="menu" aria-label="Todos">
            <ParentPicker
              itemId="" parentId={parentId || null} below={own} pending={false} error={null} sheet={sheet}
              detachLabel="None: make them on a board" depthCap={DEPTH_CAP} onChoose={pick}
            />
          </div>
        </PopoverContent>
      </Popover>
      <p className="text-[11.5px] text-[var(--text-secondary)]">{parentId ? "Each one is made under it, on its board." : "Or choose a Todo to make each one under, as a sub-Todo."}</p>
    </div>
  )
}
