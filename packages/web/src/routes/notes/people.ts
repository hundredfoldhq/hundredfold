// People's notes, asked for as `GET /api/human-notes` answers them (specs/025-notes-canvas/contracts/gateway.md). The
// gateway has no such route yet: until it does, the answer is "none", and the screens show what somebody with no notes
// of their own should see.
import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { api, ApiError } from "@/lib/api"
import type { HumanNote } from "./types"

/** Apart from the agents' notes' keys, whose cached lists a save rewrites. */
export const HUMAN_NOTES_KEY = ["human-notes"] as const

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
