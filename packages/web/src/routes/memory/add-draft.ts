/* What has been typed into "New entry", kept outside the form: closing the panel, another tab in front, a reconnect or a
 * reload must not take it. Kept per viewer in this browser tab's storage, and dropped when it is added or cancelled. */
import { useCallback, useMemo, useSyncExternalStore } from "react"
import { gatewayTransport } from "@/lib/gateway-transport"
import type { MemoryKind } from "@/lib/memory-api"

export interface AddDraft {
  /** The store picked in the form, or null: the one the page suggests. */
  store: string | null
  text: string
  kind: MemoryKind
}

export const EMPTY_DRAFT: AddDraft = { store: null, text: "", kind: "fact" }

/** Kept under the gateway it was written for, as chat drafts are: the native app opens several from one page. */
const keyOf = (viewer: string) => `hundredfold-memory-draft:${gatewayTransport().profile.origin}:${viewer}`

/** Drafts that storage refused (a private window, a full quota): held for as long as the page is. */
const unkept = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function read(viewer: string): string {
  const key = keyOf(viewer)
  try {
    return unkept.get(key) ?? sessionStorage.getItem(key) ?? ""
  } catch {
    return unkept.get(key) ?? ""
  }
}

function parse(raw: string): AddDraft {
  try {
    const value = JSON.parse(raw || "null") as Partial<AddDraft> | null
    if (!value || typeof value.text !== "string") return EMPTY_DRAFT
    return { store: typeof value.store === "string" ? value.store : null, text: value.text, kind: value.kind === "log" ? "log" : "fact" }
  } catch {
    return EMPTY_DRAFT
  }
}

function keep(viewer: string, draft: AddDraft): void {
  const key = keyOf(viewer)
  const empty = !draft.text && !draft.store && draft.kind === "fact"
  unkept.delete(key)
  try {
    if (empty) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify(draft))
  } catch {
    if (!empty) unkept.set(key, JSON.stringify(draft))
  }
  for (const listener of listeners) listener()
}

/** The draft, how to change it, and how to drop it once `sent` has been added: words typed since then stay. */
export function useAddDraft(viewer: string): [AddDraft, (next: AddDraft) => void, (sent: string) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(viewer))
  const draft = useMemo(() => parse(raw), [raw])
  const set = useCallback((next: AddDraft) => keep(viewer, next), [viewer])
  const drop = useCallback((sent: string) => { if (parse(read(viewer)).text === sent) keep(viewer, EMPTY_DRAFT) }, [viewer])
  return [draft, set, drop]
}
