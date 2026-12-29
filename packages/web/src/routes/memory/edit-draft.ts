/* An edit that is not saved yet, kept per viewer and entry (see draft-storage.ts). While there is one, the entry is being
 * edited. It holds only what was changed: a field nobody typed in follows the entry, so a save never puts back what
 * somebody else has since changed. */
import { useMemo } from "react"
import type { MemoryEntryWire, MemoryKind } from "@/lib/memory-api"
import { draftKey, keepDraft, readDraft, useDraftText } from "./draft-storage"

export interface EditDraft {
  /** The text typed, and the entry's text it was typed over. */
  text: { was: string; now: string } | null
  kind: MemoryKind | null
}

export const NO_CHANGE: EditDraft = { text: null, kind: null }

type Words = Pick<MemoryEntryWire, "text" | "kind">

export interface MergedEdit {
  text: string
  kind: MemoryKind
  /** Somebody else has changed the text that was being written over, to something else. */
  clash: boolean
  /** What a save would change. */
  patch: { text?: string; kind?: MemoryKind }
}

/** The draft laid over the entry as it is now. */
export function mergeEdit({ text, kind }: EditDraft, entry: Words): MergedEdit {
  const mine = { text: text?.now ?? entry.text, kind: kind ?? entry.kind }
  return {
    ...mine,
    clash: text !== null && entry.text !== text.was && entry.text !== text.now,
    patch: {
      ...(mine.text !== entry.text ? { text: mine.text } : {}),
      ...(mine.kind !== entry.kind ? { kind: mine.kind } : {}),
    },
  }
}

export function typedText(draft: EditDraft, entry: Words, now: string): EditDraft {
  const was = draft.text?.was ?? entry.text
  return { ...draft, text: now === was && was === entry.text ? null : { was, now } }
}

export const pickedKind = (draft: EditDraft, entry: Words, kind: MemoryKind): EditDraft =>
  ({ ...draft, kind: kind === entry.kind ? null : kind })

/** What is left of a draft once `saved` is what the entry says: whatever was typed after the save was sent. Null: nothing. */
export function leftAfter({ text, kind }: EditDraft, sent: MergedEdit["patch"], saved: Words): EditDraft | null {
  const moreText = text !== null && text.now !== (sent.text ?? text.now)
  const moreKind = kind !== null && kind !== (sent.kind ?? kind)
  if (!moreText && !moreKind) return null
  return { text: moreText ? { was: saved.text, now: text!.now } : null, kind: moreKind ? kind : null }
}

function parse(raw: string): EditDraft | null {
  try {
    const value = JSON.parse(raw || "null") as Partial<EditDraft> | null
    if (!value) return null
    const text = typeof value.text?.was === "string" && typeof value.text.now === "string" ? value.text : null
    return { text, kind: value.kind === "fact" || value.kind === "log" ? value.kind : null }
  } catch {
    return null
  }
}

const keyOf = (viewer: string, id: string) => draftKey(`edit:${id}`, viewer)

export const readEdit = (viewer: string, id: string): EditDraft | null => parse(readDraft(keyOf(viewer, id)))

/** Null forgets it, and with it that the entry was being edited. */
export const keepEdit = (viewer: string, id: string, draft: EditDraft | null): void =>
  keepDraft(keyOf(viewer, id), draft && JSON.stringify(draft))

/** Called when a save comes back, which may be once the editor is gone. A draft thrown away meanwhile stays gone. */
export function settleEdit(viewer: string, id: string, sent: MergedEdit["patch"], saved: Words): void {
  const draft = readEdit(viewer, id)
  if (draft) keepEdit(viewer, id, leftAfter(draft, sent, saved))
}

export function useEditDraft(viewer: string, id: string): EditDraft | null {
  const raw = useDraftText(keyOf(viewer, id))
  return useMemo(() => parse(raw), [raw])
}
