// The jobs and hooks kept from the operator's notes, and taking one on (specs/025-notes-canvas/contracts/gateway.md,
// "Taking on"). The gateway answers the operator alone: anybody else is told there is no such route.
import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { useMember } from "@/hooks/use-principal"
import { ApiError, get } from "@/lib/api"
import { authFetch } from "@/lib/auth"

export type JobOrHookKind = "cron" | "board_hook" | "calendar_hook"

export interface JobOrHook {
  kind: JobOrHookKind
  ref: string
  name: string
  /** `null` where it has none of its own. */
  prompt: string | null
  fingerprint: string
  stops: boolean
  unrecorded: boolean
  /** Anybody else known to have written it. */
  writers: string[]
}

export const KEPT_OUT_KEY = ["instruction-authors"] as const

/** Those whose agents are kept out now, or null for anybody the list is not for. */
export async function fetchKeptOut(): Promise<JobOrHook[] | null> {
  try {
    const { items } = await get<{ items: JobOrHook[] }>("/api/instruction-authors", { cache: "no-store" })
    return Array.isArray(items) ? items.filter((one) => one.stops) : []
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
    throw error
  }
}

const NO_CLIENT = new QueryClient()

/**
 * Not asked for a board member, who is never the operator. A page drawn without a query client asks for nothing. Asked
 * again by every screen that opens, as jobs and hooks change away from this app (`use-query-invalidation.ts`).
 */
export function useKeptOut() {
  const member = useMember() !== null
  const provided = useContext(QueryClientContext)
  const enabled = !member && provided !== undefined
  return useQuery({ queryKey: KEPT_OUT_KEY, queryFn: fetchKeptOut, enabled, staleTime: 0, refetchOnMount: "always" }, provided ?? NO_CLIENT)
}

/** Take one on for the text shown, or be handed the text as it is now where that has changed. */
export async function takeOn(item: JobOrHook): Promise<{ taken: true } | { changed: JobOrHook }> {
  const res = await authFetch(`/api/instruction-authors/${item.kind}/${encodeURIComponent(item.ref)}/own`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fingerprint: item.fingerprint }),
  })
  const body = await res.json().catch(() => ({})) as { error?: string; item?: JobOrHook }
  if (res.ok) return { taken: true }
  if (res.status === 409 && body.item) return { changed: body.item }
  throw new ApiError(res.status, body.error ?? `API error: ${res.status}`)
}
