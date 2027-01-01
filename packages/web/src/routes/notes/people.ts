// People's notes, asked for as `GET /api/human-notes` answers them (specs/025-notes-canvas/contracts/gateway.md). A
// gateway or a session with no such route answers "none", and the screens show what somebody with no notes of their own
// should see.
import { useContext } from "react"
import { keepPreviousData, QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { api, ApiError } from "@/lib/api"
import type { HumanNote } from "./types"

/** Apart from the agents' notes' keys, whose cached lists a save rewrites. */
export const HUMAN_NOTES_KEY = ["human-notes"] as const
/** Under the list's key, so that a search is asked again whenever the list is. */
export const HUMAN_SEARCH_KEY = [...HUMAN_NOTES_KEY, "search"] as const

export async function fetchHumanNotes(): Promise<HumanNote[]> {
  try {
    const { notes } = await api.listHumanNotes()
    return Array.isArray(notes) ? notes : []
  } catch (error) {
    // 404: a gateway without the route. 403: a session the route is not for.
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return []
    throw error
  }
}

const NO_CLIENT = new QueryClient()

/** The reader's own notes and those shared with them. A strip drawn without a query client asks for none. */
export function useHumanNotes(enabled = true) {
  const provided = useContext(QueryClientContext)
  return useQuery({ queryKey: HUMAN_NOTES_KEY, queryFn: fetchHumanNotes, enabled: enabled && provided !== undefined }, provided ?? NO_CLIENT)
}

/** What the gateway takes of a search. */
const QUERY_MAX = 200

/** The reader's notes, and those shared with them, that the words are in: the gateway looks through the whole of each. */
export function useHumanNoteSearch(query: string) {
  const provided = useContext(QueryClientContext)
  const asked = query.slice(0, QUERY_MAX)
  return useQuery({
    queryKey: [...HUMAN_SEARCH_KEY, asked],
    queryFn: async () => (await api.searchHumanNotes(asked)).notes,
    enabled: asked !== "" && provided !== undefined,
    // The last answer stands while the next words are looked for. It is asked each time, and none is held once the
    // search is over (FR-032).
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
  }, provided ?? NO_CLIENT)
}
