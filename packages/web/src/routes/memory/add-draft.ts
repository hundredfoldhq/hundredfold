/* What has been typed into "New entry", kept outside the form: closing the panel, another tab in front, a reconnect or a
 * reload must not take it. Kept per viewer in this browser tab's storage, and dropped when it is added or cancelled. */
import { useMemo, useSyncExternalStore } from "react"
import { gatewayTransport } from "@/lib/gateway-transport"
import type { MemoryKind } from "@/lib/memory-api"

export interface AddDraft {
  /** The store picked in the form, or null: the one the page suggests. */
  store: string | null
  text: string
  kind: MemoryKind
  /** These words have been sent and are not answered for yet. */
  sent?: boolean
  /** Why they were not added. Kept with them, so it is said even if the page was left before the answer came. */
  failed?: string | null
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
    return { store: typeof value.store === "string" ? value.store : null, text: value.text, kind: value.kind === "log" ? "log" : "fact",
      sent: value.sent === true, failed: typeof value.failed === "string" ? value.failed : null }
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

/** The draft, and what may happen to it. These may be called once the page is gone: a slow add is answered whenever it is. */
export function useAddDraft(viewer: string) {
  const raw = useSyncExternalStore(subscribe, () => read(viewer))
  const draft = useMemo(() => parse(raw), [raw])
  const actions = useMemo(() => ({
    /** Words all taken out are done with, and so is whatever was to be said of them. */
    change: (next: AddDraft) => keep(viewer, next.text ? next : { ...next, sent: false, failed: null }),
    sending: () => keep(viewer, { ...parse(read(viewer)), sent: true, failed: null }),
    /** `text` has been added: words typed since then stay. */
    added: (text: string) => { if (parse(read(viewer)).text === text) keep(viewer, EMPTY_DRAFT) },
    /** What was sent was not added, which is nothing to say if it was thrown away meanwhile. */
    refused: (why: string) => {
      const now = parse(read(viewer))
      if (now.sent) keep(viewer, { ...now, sent: false, failed: why })
    },
  }), [viewer])
  return { draft, ...actions }
}
