import type { SprintWire } from "@/lib/sprint-api"
import { PickerNote, PickerRow } from "./picker-shell"

/* The New Todo dialog's Sprint picker: the open sprints (planned and active; a closed one takes nothing new) and
 * "No sprint". It reads a draft, not a Todo, so it takes the choice and the list directly. */

export function SprintPickerContent({
  sprints,
  selectedId,
  commit,
  sheet,
  onDone,
}: {
  sprints: SprintWire[]
  /** The sprint id the draft is bound for, or null for none. */
  selectedId: string | null
  commit: (sprintId: string | null) => void
  sheet?: boolean
  onDone: () => void
}) {
  // Always commits, even to what is already shown: with the list unloaded the shown "No sprint" is only a
  // placeholder, and an explicit pick must still become an explicit `sprint: null` in the create.
  const choose = (id: string | null) => {
    commit(id)
    onDone()
  }
  const open = sprints.filter((sprint) => sprint.status !== "closed")
  return (
    <>
      {open.map((sprint) => (
        <PickerRow
          key={sprint.id}
          sheet={sheet}
          label={sprint.name}
          sub={sprint.status === "active" ? "Active" : undefined}
          checked={selectedId === sprint.id}
          onSelect={() => choose(sprint.id)}
          testId={`sprint-option-${sprint.id}`}
        />
      ))}
      <PickerRow
        sheet={sheet}
        label={<span className="text-[var(--text-tertiary)]">No sprint</span>}
        checked={selectedId === null}
        onSelect={() => choose(null)}
        testId="sprint-option-none"
      />
      {open.length === 0 && <PickerNote>No open sprints — plan one from the sprints menu.</PickerNote>}
    </>
  )
}
