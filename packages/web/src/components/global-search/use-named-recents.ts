import { useMemo } from "react"
import { useHumanNotes } from "@/routes/notes/people"
import { personNoteOf, type RecentItem } from "./recents"

/**
 * The recents as they are shown. A person's note is kept as its address alone, so its title is asked for here, and one the
 * reader can no longer open is left out (FR-032).
 */
export function useNamedRecents(recents: readonly RecentItem[], open: boolean): RecentItem[] {
  const notes = useHumanNotes(open && recents.some((item) => personNoteOf(item.href))).data
  return useMemo(() => recents.flatMap((item) => {
    const id = personNoteOf(item.href)
    if (id === undefined) return [item]
    const note = notes?.find((one) => one.id === id && !one.deletedAt)
    return note ? [{ ...item, label: note.title || "Untitled", look: note.hasCanvas ? "canvas" as const : "page" as const }] : []
  }), [recents, notes])
}
