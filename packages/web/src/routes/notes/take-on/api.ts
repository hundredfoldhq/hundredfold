// The jobs and hooks kept from the operator's notes, and taking one on (specs/025-notes-canvas/contracts/gateway.md,
// "Taking on"). The gateway answers the operator alone: anybody else is told there is no such route.
import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { useMember } from "@/hooks/use-principal"
import { ApiError, get } from "@/lib/api"
import { authFetch } from "@/lib/auth"
import { fetchHumanNotes, HUMAN_NOTES_KEY } from "../people"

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

/**
 * Whether the reader has a note of their own that is not deleted. Before that there is nothing to keep agents from, so no
 * screen says who is kept out. The list is still there by its address.
 */
export function useHasOwnNote(): boolean {
  const member = useMember() !== null
  const provided = useContext(QueryClientContext)
  const enabled = !member && provided !== undefined
  const { data } = useQuery({ queryKey: HUMAN_NOTES_KEY, queryFn: fetchHumanNotes, enabled, refetchOnMount: true }, provided ?? NO_CLIENT)
  return data?.some((note) => note.role === "owner" && !note.deletedAt) === true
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

export interface TodoWords { kind: "todo" | "comment" | "project"; name?: string; text: string }

/** Whether who wrote on a Todo keeps its agents from the operator's notes, and for the unrecorded, what taking it on covers. */
export type TodoAuthors = { state: "clear" | "somebody_else" } | { state: "unrecorded"; texts: TodoWords[]; fingerprint: string }

/** Under the Todo's own keys, so that whatever reads the Todo again reads this again. */
const todoAuthorsKey = (id: string) => ["work-item", id, "instruction-authors"] as const

/** Null for anybody it is not for, as with the list. */
async function fetchTodoAuthors(id: string): Promise<TodoAuthors | null> {
  try {
    return await get<TodoAuthors>(`/api/instruction-authors/todo/${encodeURIComponent(id)}`, { cache: "no-store" })
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return null
    throw error
  }
}

export function useTodoAuthors(id: string, wanted = true) {
  const member = useMember() !== null
  const provided = useContext(QueryClientContext)
  const client = provided ?? NO_CLIENT
  const enabled = wanted && !member && provided !== undefined
  const query = useQuery({ queryKey: todoAuthorsKey(id), queryFn: () => fetchTodoAuthors(id), enabled, staleTime: 0, refetchOnMount: "always" }, client)
  return { data: query.data, replace: (next: TodoAuthors) => client.setQueryData(todoAuthorsKey(id), next), reread: () => client.invalidateQueries({ queryKey: todoAuthorsKey(id) }) }
}

/** Read again all that says who is kept from the operator's notes: the list, and every Todo's line. */
export function refreshKeptOut(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: KEPT_OUT_KEY })
  void client.invalidateQueries({ queryKey: ["work-item"], predicate: (query) => query.queryKey[2] === "instruction-authors" })
}

export async function takeTodoOn(id: string, fingerprint: string): Promise<{ taken: true } | { changed: TodoAuthors }> {
  const res = await authFetch(`/api/instruction-authors/todo/${encodeURIComponent(id)}/own`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fingerprint }),
  })
  const body = await res.json().catch(() => ({})) as { error?: string; todo?: TodoAuthors }
  if (res.ok) return { taken: true }
  if (res.status === 409 && body.todo) return { changed: body.todo }
  throw new ApiError(res.status, body.error ?? `API error: ${res.status}`)
}
