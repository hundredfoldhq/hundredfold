import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useDepartments } from "@/hooks/use-departments"
import { LazyNewTodoDialog, NEW_TODO_PRELOAD } from "@/routes/todos/new-todo-dialog-lazy"
import { useOrg } from "@/routes/todos/use-todos"
import { SeriesEditor } from "../series/series-editor"
import type { Prefill } from "./busy-form"
import { BusyEditor } from "./busy-editor"
import { entriesOf, hintOf, type MenuEntryId, type MenuPlace } from "./menu-entries"

interface EntriesProps {
  place: MenuPlace
  /** The day they would be made on. */
  day: string
  /** They would be made at a time, as on a slot. */
  timed?: boolean
  onPick: (entry: MenuEntryId) => void
}

const Words = ({ label, hint }: { label: string; hint: string }) => <span className="min-w-0 flex-1"><b>{label}</b><small>{hint}</small></span>

/** The same entries as rows to press, for the bottom sheet that stands in for the menu on a phone. */
export function EntryList({ place, day, timed = place === "slot", onPick }: EntriesProps) {
  return (
    <ul className="cal cal-sheet">
      {entriesOf(place).map((entry) => (
        <li key={entry.id}>
          <button type="button" aria-label={entry.label} aria-description={hintOf(entry, day, timed)} onClick={() => onPick(entry.id)} className="cal-mi">
            <entry.icon size={20} aria-hidden /><Words label={entry.label} hint={hintOf(entry, day, timed)} />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The items of one menu, drawn from the shared list (`menu-entries.ts`), each of which opens `EntryEditor`. */
export function EntryItems({ place, day, timed = place === "slot", onPick }: EntriesProps) {
  return (
    <>
      {entriesOf(place).map((entry) => (
        <DropdownMenuItem key={entry.id} textValue={entry.label} aria-label={entry.label} onClick={() => onPick(entry.id)} {...(entry.id === "todo" ? NEW_TODO_PRELOAD : {})}>
          <span className="cal flex w-full"><span className="cal-mi !min-h-0 !p-0 hover:!bg-transparent"><entry.icon size={18} aria-hidden /><Words label={entry.label} hint={hintOf(entry, day, timed)} /></span></span>
        </DropdownMenuItem>
      ))}
    </>
  )
}

function NewTodo({ onClose, onMade }: { onClose: () => void; onMade?: (todoId: string) => void }) {
  const org = useOrg()
  const departments = useDepartments()
  return (
    <LazyNewTodoDialog
      onClose={onClose} onCreated={onClose} onTodoMade={onMade} onFailed={onClose}
      defaults={{ employees: org.data?.employees ?? [], departments: departments.data ?? [] }}
    />
  )
}

/**
 * What an entry of the menu opens, with `prefill` (a day, and a start and end when it was opened on a slot) already in
 * it: one of the blocked-time editors, the new-Todo form, or the repeating Todo's.
 */
export function EntryEditor({ entry, prefill, owner, zone, sheet, onClose, onTodo }: {
  entry: MenuEntryId
  prefill: Prefill
  owner: string | undefined
  zone: string
  sheet: boolean
  onClose: () => void
  /** The Todo the new-Todo form made, once it has: a slot gives it its block (call C72). */
  onTodo?: (todoId: string) => void
}) {
  const common = { prefill, owner, zone, sheet, onClose }
  switch (entry) {
    case "block": return <BusyEditor kind="block" {...common} />
    case "unavailable": return <BusyEditor kind="unavailable" {...common} />
    case "event": return <BusyEditor kind="event" {...common} />
    case "days-off": return <BusyEditor kind="days_off" {...common} />
    case "repeat": return <SeriesEditor day={prefill.day} owner={owner} sheet={sheet} onClose={onClose} />
    case "todo": return <NewTodo onClose={onClose} onMade={onTodo} />
  }
}
