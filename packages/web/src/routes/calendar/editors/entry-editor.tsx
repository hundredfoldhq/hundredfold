import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useDepartments } from "@/hooks/use-departments"
import { LazyNewTodoDialog, NEW_TODO_PRELOAD } from "@/routes/todos/new-todo-dialog-lazy"
import { useOrg } from "@/routes/todos/use-todos"
import { SeriesEditor } from "../series/series-editor"
import type { Prefill } from "./busy-form"
import { BusyEditor } from "./busy-editor"
import { entriesOf, type MenuEntryId, type MenuPlace } from "./menu-entries"

/** The items of one menu, drawn from the shared list (`menu-entries.ts`), each of which opens `EntryEditor`. */
export function EntryItems({ place, onPick }: { place: MenuPlace; onPick: (entry: MenuEntryId) => void }) {
  return (
    <>
      {entriesOf(place).map((entry) => (
        <DropdownMenuItem
          key={entry.id} className="max-[700px]:min-h-11" onClick={() => onPick(entry.id)} {...(entry.id === "todo" ? NEW_TODO_PRELOAD : {})}
        >
          <entry.icon aria-hidden />{entry.label}…
        </DropdownMenuItem>
      ))}
    </>
  )
}

function NewTodo({ onClose }: { onClose: () => void }) {
  const org = useOrg()
  const departments = useDepartments()
  return (
    <LazyNewTodoDialog
      onClose={onClose} onCreated={onClose} onFailed={onClose}
      defaults={{ employees: org.data?.employees ?? [], departments: departments.data ?? [] }}
    />
  )
}

/**
 * What an entry of the menu opens, with `prefill` (a day, and a start and end when it was opened on a slot) already in
 * it: one of the blocked-time editors, the new-Todo form, or the repeating Todo's.
 */
export function EntryEditor({ entry, prefill, owner, zone, sheet, onClose }: {
  entry: MenuEntryId
  prefill: Prefill
  owner: string | undefined
  zone: string
  sheet: boolean
  onClose: () => void
}) {
  const common = { prefill, owner, zone, sheet, onClose }
  switch (entry) {
    case "block": return <BusyEditor kind="block" {...common} />
    case "unavailable": return <BusyEditor kind="unavailable" {...common} />
    case "event": return <BusyEditor kind="event" {...common} />
    case "days-off": return <BusyEditor kind="days_off" {...common} />
    case "repeat": return <SeriesEditor day={prefill.day} owner={owner} sheet={sheet} onClose={onClose} />
    case "todo": return <NewTodo onClose={onClose} />
  }
}
