/* An edit that is not saved yet, kept per viewer and entry (see draft-storage.ts). While there is one, the entry is being
 * edited. It holds only what was changed: a field nobody typed in follows the entry, so a save never puts back what
 * somebody else has since changed. While a save is on its way, a field typed back to what the entry still says is kept:
 * the entry is about to say something else. A save that fails drops it again. One that went unanswered may have been made,
 * so the draft keeps what it sent until the entry is read again. */
import { useMemo } from "react"
import type { MemoryEntryWire, MemoryKind } from "@/lib/memory-api"
import { draftKey, draftKeys, keepDraft, readDraft, useDraftText } from "./draft-storage"

export interface EditDraft {
  /** The text typed, and the entry's text it was typed over. */
  text: { was: string; now: string } | null
  kind: MemoryKind | null
  /** The fields of a save that is not answered for: the entry may say them or not, until it is read by someone who began
   *  after that save did. `token` says which save. */
  owed?: { token: string; text: boolean; kind: boolean }
  /** The store the entry was last read in. Its words are that store's, and go when the viewer may no longer read it. */
  from?: EditFrom
}

export interface EditFrom {
  store: string
  private: boolean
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

/** Whether the entry's text is news to whoever wrote `text`: not what they wrote over, what they wrote, or what they are
 *  saving, which can be read back before the save is answered. */
const clashes = (text: EditDraft["text"], entry: Words, sending: string | undefined): boolean =>
  text !== null && entry.text !== text.was && entry.text !== text.now && entry.text.trim() !== sending?.trim()

/** What a save sends: what differs, and whatever is held of an unanswered save's, since the entry read before that one
 *  says nothing of what needs saving. */
const patchOf = ({ text, kind, owed }: EditDraft, mine: Words, entry: Words): MergedEdit["patch"] => ({
  ...(mine.text !== entry.text || (owed?.text && text) ? { text: mine.text } : {}),
  ...(mine.kind !== entry.kind || (owed?.kind && kind) ? { kind: mine.kind } : {}),
})

/** The draft laid over the entry as it is now. `sending` is the text of a save on its way. */
export function mergeEdit(draft: EditDraft, entry: Words, sending?: string): MergedEdit {
  const { text, kind } = draft
  const mine = { text: text?.now ?? entry.text, kind: kind ?? entry.kind }
  return {
    ...mine,
    clash: clashes(text, entry, sending),
    patch: patchOf(draft, mine, entry),
  }
}

export function typedText(draft: EditDraft, entry: Words, now: string, saving = false): EditDraft {
  const was = draft.text?.was ?? entry.text
  return { ...draft, text: !saving && !draft.owed?.text && now === was && was === entry.text ? null : { was, now } }
}

export const pickedKind = (draft: EditDraft, entry: Words, kind: MemoryKind, saving = false): EditDraft =>
  ({ ...draft, kind: !saving && !draft.owed?.kind && kind === entry.kind ? null : kind })

/** What is left of a draft once `saved` is what the entry says: whatever was typed after the save was sent. Null: nothing. */
export function leftAfter({ text, kind }: EditDraft, sent: MergedEdit["patch"], saved: Words): EditDraft | null {
  // A field that was not sent is measured against what was saved: it was not touched then, so it has been since.
  const moreText = text !== null && text.now !== (sent.text ?? saved.text)
  const moreKind = kind !== null && kind !== (sent.kind ?? saved.kind)
  if (!moreText && !moreKind) return null
  return { text: moreText ? { was: saved.text, now: text!.now } : null, kind: moreKind ? kind : null }
}

/** A tab may hold a draft from before this said which fields: it is owed for both. */
const owedIn = (value: Partial<EditDraft> & { unsettled?: boolean }): EditDraft["owed"] =>
  value.owed ?? (value.unsettled ? { token: "earlier", text: true, kind: true } : undefined)

function parse(raw: string): EditDraft | null {
  try {
    const value = JSON.parse(raw || "null") as Partial<EditDraft> | null
    if (!value) return null
    const text = typeof value.text?.was === "string" && typeof value.text.now === "string" ? value.text : null
    return { text, kind: value.kind === "fact" || value.kind === "log" ? value.kind : null, owed: owedIn(value), from: value.from }
  } catch {
    return null
  }
}

const keyOf = (viewer: string, id: string) => draftKey(viewer, id)

export const readEdit = (viewer: string, id: string): EditDraft | null => parse(readDraft(keyOf(viewer, id)))

/** Null forgets it, and with it that the entry was being edited. A draft that does not say where its entry is keeps
 *  what was said before. */
export const keepEdit = (viewer: string, id: string, draft: EditDraft | null): void =>
  keepDraft(keyOf(viewer, id), draft && JSON.stringify({ ...draft, from: draft.from ?? readEdit(viewer, id)?.from }))

/** The entry was read here: its draft, if there is one, belongs to this store now. */
export function placeEdit(viewer: string, id: string, { store, private: hidden }: EditFrom): void {
  const draft = readEdit(viewer, id)
  if (draft && (draft.from?.store !== store || draft.from.private !== hidden)) keepEdit(viewer, id, { ...draft, from: { store, private: hidden } })
}

/** Forgets every edit of an entry in a store the viewer has lost. */
export function dropEdits(viewer: string, lost: (store: string) => boolean): void {
  for (const key of draftKeys(`${draftKey(viewer)}:`)) {
    const from = parse(readDraft(key))?.from
    if (from && lost(from.store)) keepDraft(key, null)
  }
}

/** The drafts with a save on its way, which no read settles. Not kept: a page loaded again has sent none. */
const onTheWay = new Set<string>()

/** A save of `patch` is going out. Says whether an earlier one was still owed a read. */
export function sentEdit(viewer: string, id: string, patch: MergedEdit["patch"]): boolean {
  onTheWay.add(keyOf(viewer, id))
  const draft = readEdit(viewer, id)
  if (!draft) return false
  // What an earlier one sent and is still held goes out with this one (mergeEdit), so this patch says it all.
  const owed = { token: Math.random().toString(36).slice(2), text: patch.text !== undefined, kind: patch.kind !== undefined }
  keepEdit(viewer, id, { ...draft, owed })
  return !!draft.owed
}

/** Called when a save comes back, which may be once the editor is gone. A draft thrown away meanwhile stays gone. */
export function settleEdit(viewer: string, id: string, sent: MergedEdit["patch"], saved: Words): void {
  onTheWay.delete(keyOf(viewer, id))
  const draft = readEdit(viewer, id)
  if (draft) keepEdit(viewer, id, leftAfter(draft, sent, saved))
}

/** The gateway refused a save. `current` is the entry as it sent it, `cached` as the page last read it. */
export function refusedEdit(viewer: string, id: string, owing: boolean, current: Words | undefined, cached: Words | undefined): void {
  onTheWay.delete(keyOf(viewer, id))
  // Without the entry, what an earlier save is owed for cannot be told from a copy read before it.
  const entry = current ?? (owing ? undefined : cached)
  if (entry) settleFailedEdit(viewer, id, entry)
}

/** A save went unanswered. A field it did not send, put back to what the entry says, is no change. */
export function unansweredEdit(viewer: string, id: string, cached: Words | undefined): void {
  onTheWay.delete(keyOf(viewer, id))
  const draft = readEdit(viewer, id)
  if (!draft?.owed) return
  const { owed } = draft
  const text = !owed.text && draft.text?.now === cached?.text ? null : draft.text
  const kind = !owed.kind && draft.kind === cached?.kind ? null : draft.kind
  keepEdit(viewer, id, { text, kind, owed })
}

/** What a read beginning now would settle: nothing while a save is on its way. */
export function owedRead(viewer: string, id: string): string | undefined {
  return onTheWay.has(keyOf(viewer, id)) ? undefined : readEdit(viewer, id)?.owed?.token
}

/** Called when a save fails, with the entry as it is by then. A field that says what the entry does is no change any
 *  more, and kept it would be sent over one made later. */
export function settleFailedEdit(viewer: string, id: string, entry: Words): void {
  const draft = readEdit(viewer, id)
  if (!draft) return
  const text = draft.text?.now === entry.text ? null : draft.text
  keepEdit(viewer, id, { text, kind: draft.kind === entry.kind ? null : draft.kind })
}

export function useEditDraft(viewer: string, id: string): EditDraft | null {
  const raw = useDraftText(keyOf(viewer, id))
  return useMemo(() => parse(raw), [raw])
}
