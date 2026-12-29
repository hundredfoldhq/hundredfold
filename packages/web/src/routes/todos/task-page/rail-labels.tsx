import { useRef } from "react"
import { Plus } from "@/components/ui/icon"
import type { WorkItemLabelWire } from "@/lib/api"
import { LabelChip } from "./label-chip"
import type { RailPickers } from "./props-rail"
import { RailKicker } from "./rail-rows"

/** The rail's Labels field: each label with its ×, and the control that opens the picker, which says what it does while there
 *  is no label beside it to show. Read-only without a picker, and then absent when there is nothing to read. */
export function RailLabels({ labels, pick }: {
  labels: WorkItemLabelWire[]
  pick: ReturnType<NonNullable<RailPickers["rowFor"]>>
}) {
  const edit = useRef<HTMLButtonElement>(null)
  if (!pick && labels.length === 0) return null
  const remove = pick?.onRemoveLabel
  const none = labels.length === 0
  return (
    <>
      <RailKicker later>Labels</RailKicker>
      <div className="relative">
        <div className="flex flex-wrap gap-1.5 pt-1" data-testid="rail-labels">
          {labels.map((label) => (
            <LabelChip
              key={label.id}
              label={label}
              // The × goes with its chip, so focus moves to the control that stays.
              onRemove={remove && (() => { remove(label); edit.current?.focus() })}
            />
          ))}
          {pick && (
            <button
              ref={edit}
              type="button"
              data-testid="rail-labels-add"
              data-picker-anchor="labels"
              aria-label={none ? "Add label" : "Edit labels"}
              aria-haspopup="dialog"
              aria-expanded={pick.open}
              onClick={pick.onOpen}
              className="focus-outline relative flex h-6 min-w-6 items-center justify-center gap-1 rounded-full bg-[var(--fill-tertiary)] px-[7px] text-[11.5px] font-medium text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']"
            >
              <Plus size={11} aria-hidden />
              {none && "Add label"}
            </button>
          )}
        </div>
        {pick?.picker}
      </div>
    </>
  )
}
