/* What has been typed into "New entry", kept outside the form: closing the panel, another tab in front, a reconnect or a
 * reload must not take it. Kept per viewer in this browser tab's storage, and dropped when it is added or cancelled. */
import { useCallback, useState } from "react"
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

function stored(viewer: string): AddDraft {
  try {
    const value = JSON.parse(sessionStorage.getItem(keyOf(viewer)) ?? "null") as Partial<AddDraft> | null
    if (!value || typeof value.text !== "string") return EMPTY_DRAFT
    return { store: typeof value.store === "string" ? value.store : null, text: value.text, kind: value.kind === "log" ? "log" : "fact" }
  } catch {
    return EMPTY_DRAFT
  }
}

/** Storage that refuses (a private window, a full quota) leaves the draft in the page alone. */
function keep(viewer: string, draft: AddDraft): void {
  try {
    if (draft.text || draft.store || draft.kind !== "fact") sessionStorage.setItem(keyOf(viewer), JSON.stringify(draft))
    else sessionStorage.removeItem(keyOf(viewer))
  } catch {
    // The state below still holds it.
  }
}

export function useAddDraft(viewer: string): [AddDraft, (next: AddDraft) => void] {
  const [held, setHeld] = useState(() => ({ viewer, draft: stored(viewer) }))
  const draft = held.viewer === viewer ? held.draft : stored(viewer)
  const set = useCallback((next: AddDraft) => {
    keep(viewer, next)
    setHeld({ viewer, draft: next })
  }, [viewer])
  return [draft, set]
}
