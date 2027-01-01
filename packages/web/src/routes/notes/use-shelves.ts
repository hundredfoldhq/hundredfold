import { useMemo } from "react"
import { useMember } from "@/hooks/use-principal"
import { useHumanNotes } from "./people"
import { agentNote, humanNote, matching, newestFirst, type ShelfNote } from "./shelf-list"
import { useNotes } from "./use-notes"

export interface ShelfState {
  notes: ShelfNote[]
  loading: boolean
  error: boolean
}

/** The three shelves, narrowed by a search. A board member gets no agents' notes (FR-018): `agents` is null for them. */
export function useShelves(query = ""): { mine: ShelfState; shared: ShelfState; agents: ShelfState | null } {
  const member = useMember() !== null
  const people = useHumanNotes()
  const files = useNotes(query, !member)

  const theirs = useMemo(() => {
    const notes = newestFirst(matching((people.data ?? []).map(humanNote), query))
    return { mine: notes.filter((note) => !note.owner), shared: notes.filter((note) => note.owner) }
  }, [people.data, query])
  const agentNotes = useMemo(() => newestFirst((files.data?.notes ?? []).map(agentNote)), [files.data])

  const fromPeople = { loading: people.isPending, error: people.isError && !people.data }
  return {
    mine: { notes: theirs.mine, ...fromPeople },
    shared: { notes: theirs.shared, ...fromPeople },
    agents: member ? null : { notes: agentNotes, loading: files.isPending, error: files.isError && !files.data },
  }
}
