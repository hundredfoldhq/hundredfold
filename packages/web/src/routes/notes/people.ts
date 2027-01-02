// People's notes, asked for as `GET /api/human-notes` answers them (specs/025-notes-canvas/contracts/gateway.md). A
// gateway or a session with no such route answers "none", and the screens show what somebody with no notes of their own
// should see.
import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { api, ApiError } from "@/lib/api"
import { announceFeaturesChanged } from "@/hooks/use-features"
import { useKeptAnswer } from "@/lib/kept-answer"
import type { HumanNote } from "./types"

/** Apart from the agents' notes' keys, whose cached lists a save rewrites. */
export const HUMAN_NOTES_KEY = ["human-notes"] as const
/** Under the list's key, so that a search is asked again whenever the list is. */
export const HUMAN_SEARCH_KEY = [...HUMAN_NOTES_KEY, "search"] as const

/** The notes a route answers with, and none where there is no such route to ask. */
async function notesFrom<Note extends HumanNote>(asking: () => Promise<{ notes: Note[] }>): Promise<Note[]> {
  try {
    const { notes } = await asking()
    return Array.isArray(notes) ? notes : []
  } catch (error) {
    // 404: a gateway without the route, or with Notes switched off. 403: a session the route is not for.
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      // A member's app is told of no switch, so it asks what is on again, and says that Notes is off where it is.
      if (error.status === 404) announceFeaturesChanged()
      return []
    }
    throw error
  }
}

export const fetchHumanNotes = (): Promise<HumanNote[]> => notesFrom(() => api.listHumanNotes())

const NO_CLIENT = new QueryClient()

/** The reader's own notes and those shared with them. A strip drawn without a query client asks for none. */
export function useHumanNotes(enabled = true) {
  const provided = useContext(QueryClientContext)
  // Asked again each time a screen comes to show them: one shared or taken back while no screen did would otherwise wait.
  return useQuery(
    { queryKey: HUMAN_NOTES_KEY, queryFn: fetchHumanNotes, enabled: enabled && provided !== undefined, refetchOnMount: "always" },
    provided ?? NO_CLIENT)
}

/** What the gateway takes of a search. */
const QUERY_MAX = 200

const without = <Note extends HumanNote>(notes: Note[], gone: unknown): Note[] => notes.filter((note) => note.id !== gone)

/** The reader's notes, and those shared with them, that the words are in: the gateway looks through the whole of each. */
export function useHumanNoteSearch(query: string) {
  const provided = useContext(QueryClientContext)
  const asked = query.slice(0, QUERY_MAX)
  // Asked each time, and no answer is cached once it is off the screen (FR-032).
  const search = useQuery({
    queryKey: [...HUMAN_SEARCH_KEY, asked],
    queryFn: () => notesFrom(() => api.searchHumanNotes(asked)),
    enabled: asked !== "" && provided !== undefined,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
  }, provided ?? NO_CLIENT)
  return { data: useKeptAnswer(asked !== "", search.data, search.isError, without), isError: search.isError }
}
