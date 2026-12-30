/* What has been typed into "New entry" (see draft-storage.ts), dropped when it is added or cancelled. */
import { useMemo } from "react"
import type { MemoryKind } from "@/lib/memory-api"
import { draftKey, keepDraft, readDraft, useDraftText } from "./draft-storage"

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

/** Said of words whose fate is not known: no answer came back, or the gateway failed part way. */
export const UNCONFIRMED = "The gateway did not confirm it, so it may have been added. Look in the list before you try again. Your text is still here."

/** What was sent to be added. */
export type Added = Required<Pick<AddDraft, "text" | "kind">> & { store: string }

export const EMPTY_DRAFT: AddDraft = { store: null, text: "", kind: "fact" }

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

const keyOf = (viewer: string) => draftKey(viewer)
const read = (viewer: string): string => readDraft(keyOf(viewer))

function keep(viewer: string, draft: AddDraft): void {
  const empty = !draft.text && !draft.store && draft.kind === "fact"
  keepDraft(keyOf(viewer), empty ? null : JSON.stringify(draft))
}

/** The draft, and what may happen to it. These may be called once the page is gone: a slow add is answered whenever it is. */
export function useAddDraft(viewer: string) {
  const raw = useDraftText(keyOf(viewer))
  const draft = useMemo(() => parse(raw), [raw])
  const actions = useMemo(() => ({
    /** Words all taken out are done with, and so is whatever was to be said of them. */
    change: (next: AddDraft) => keep(viewer, next.text ? next : { ...next, sent: false, failed: null }),
    sending: () => keep(viewer, { ...parse(read(viewer)), sent: true, failed: null }),
    /** It has been added. Words typed since then stay, as do a store and a Kind picked since. */
    added: (done: Added) => {
      const now = parse(read(viewer))
      if (now.text !== done.text) return
      const store = now.store === done.store ? null : now.store
      keep(viewer, { text: "", store, kind: now.kind === done.kind ? "fact" : now.kind })
    },
    /** What was sent did not go in, or may not have, which is nothing to say if it was thrown away meanwhile. */
    refused: (why: string) => {
      const now = parse(read(viewer))
      if (now.sent) keep(viewer, { ...now, sent: false, failed: why })
    },
  }), [viewer])
  return { draft, ...actions }
}
