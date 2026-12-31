import { useCallback, useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { useMember } from "@/hooks/use-principal"
import { api } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import { noteLook, parseNoteTabId, type NoteLook, type NoteRef } from "./note-address"
import { useHumanNotes } from "./people"

interface NamedItem {
  id: string
  title: string
  noteLook?: NoteLook
}

const NO_CLIENT = new QueryClient()

/**
 * Names the notes' tabs for the strips: each takes its note's title and icon from the list the sidebar reads, so a
 * rename shows in both at once. A note no list holds (lost, deleted, not yet read) stays "Note". Titles are only ever
 * in memory: a tab's id, which is what the browser keeps, says where the note is and nothing of what it is called.
 */
export function useNoteNames(tabIds: readonly string[]) {
  const provided = useContext(QueryClientContext)
  const member = useMember() !== null
  const refs = tabIds.map(parseNoteTabId).filter((ref): ref is NoteRef => ref !== null)
  // A board member does not get agents' notes (FR-018), so their app never asks for the list.
  const enabled = provided !== undefined && !member && refs.some((ref) => ref.kind === "agent")
  const agents = useQuery({ queryKey: queryKeys.notes.list(), queryFn: () => api.listNotes(), enabled }, provided ?? NO_CLIENT).data
  const people = useHumanNotes(refs.some((ref) => ref.kind === "human")).data
  return useCallback(<Item extends NamedItem>(item: Item): Item => {
    const ref = parseNoteTabId(item.id)
    if (!ref) return item
    if (ref.kind === "agent") {
      const note = agents?.notes.find((one) => one.path === ref.path)
      return note ? { ...item, title: note.title || "Note" } : item
    }
    const note = people?.find((one) => one.id === ref.id && !one.deletedAt)
    return note ? { ...item, title: note.title || "Note", noteLook: noteLook(ref, note.hasCanvas) } : item
  }, [agents, people])
}
