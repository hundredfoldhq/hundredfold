import { useMemo } from "react"
import { useDebouncedQuery } from "@/components/global-search/use-global-search"
import { useMember } from "@/hooks/use-principal"
import { useHumanNoteSearch, useHumanNotes } from "./people"
import { agentNote, humanNote, newestFirst, titledFirst, type ShelfNote } from "./shelf-list"
import { useNotes } from "./use-notes"

export interface ShelfState {
  notes: ShelfNote[]
  loading: boolean
  error: boolean
}

/** The reader's own and those shared with them: the whole list, or what a search found in the order it found them. */
function usePeopleShelf(query: string): { notes: ShelfNote[]; loading: boolean; error: boolean } {
  const all = useHumanNotes()
  // A search is asked once the typing settles.
  const settled = useDebouncedQuery(query)
  const search = useHumanNoteSearch(query && settled)
  const notes = useMemo(() => {
    if (!query) return newestFirst((all.data ?? []).map(humanNote))
    return (search.data ?? []).map((note) => ({ ...humanNote(note), found: { snippet: note.found?.snippet, words: query } }))
  }, [query, all.data, search.data])
  if (!query) return { notes, loading: all.isPending, error: all.isError && !all.data }
  return { notes, loading: search.data === undefined && !search.isError, error: search.isError && !search.data }
}

/** The three shelves, narrowed by a search. A board member gets no agents' notes (FR-018): `agents` is null for them. */
export function useShelves(query = ""): { mine: ShelfState; shared: ShelfState; agents: ShelfState | null } {
  const member = useMember() !== null
  const people = usePeopleShelf(query)
  const files = useNotes(query, !member)

  const theirs = useMemo(() => ({
    mine: people.notes.filter((note) => !note.owner), shared: people.notes.filter((note) => note.owner),
  }), [people.notes])
  const agentNotes = useMemo(() => titledFirst(newestFirst((files.data?.notes ?? []).map(agentNote)), query), [files.data, query])

  const fromPeople = { loading: people.loading, error: people.error }
  return {
    mine: { notes: theirs.mine, ...fromPeople },
    shared: { notes: theirs.shared, ...fromPeople },
    agents: member ? null : { notes: agentNotes, loading: files.isPending, error: files.isError && !files.data },
  }
}
