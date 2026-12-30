/*
 * Everything that changes one entry. An entry has at most one change on its way, whoever asks and from wherever, so none
 * is ever sent twice; and what is to happen when it is answered belongs to the change itself, not to the button that
 * asked, which may be long gone.
 */
import { useMutationState, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query"
import {
  memoryApi, MemoryApiError, type MemoryDetailWire, type MemoryEntryWire, type MemoryKind, type MemoryListWire,
} from "@/lib/memory-api"
import { refreshMemory } from "@/lib/memory-refresh"
import { keepEdit, refusedEdit, sentEdit, settleEdit, unansweredEdit } from "./edit-draft"
import { forget, record, type MoveAsk } from "./outcomes"

export type EntryAction =
  | { type: "save"; patch: { text?: string; kind?: MemoryKind }; version: number }
  | { type: "archive"; version: number }
  | { type: "restore"; version: number }
  | { type: "pin"; pinned: boolean }
  /** `ask` is the question this move answers yes to: without it, a move out of a private store is asked about first. */
  | { type: "move"; store: string; storeName: string; fromName?: string; version: number; ask?: MoveAsk }
  | { type: "delete"; version: number }

export const entryKey = (id: string) => ["memory", "entry", id]
const actionKey = (id: string) => ["memory", "act", id]

type Answer = { entry: MemoryEntryWire } | { deleted: true }

function request(id: string, action: EntryAction): Promise<Answer> {
  switch (action.type) {
    case "save": return memoryApi.edit(id, { ...action.patch, version: action.version })
    case "archive": return memoryApi.archive(id, action.version)
    case "restore": return memoryApi.restore(id, action.version)
    case "pin": return memoryApi.pin(id, action.pinned)
    case "move": return action.ask ? memoryApi.move(id, action.store, action.version, true) : memoryApi.move(id, action.store, action.version)
    case "delete": return memoryApi.remove(id, action.version)
  }
}

/** What the action did to the entry, as a past participle. */
function done(action: EntryAction): string {
  if (action.type === "pin") return action.pinned ? "pinned" : "unpinned"
  return { save: "saved", archive: "archived", restore: "restored", move: "moved", delete: "deleted" }[action.type]
}

export function successWords(action: EntryAction): string {
  if (action.type === "move") return `Moved to ${action.storeName}.`
  if (action.type === "delete") return "Deleted for good."
  const word = done(action)
  return `${word[0]!.toUpperCase()}${word.slice(1)}.`
}

/** The gateway answered that it did not do it. Anything else leaves open whether it did. */
const refused = (error: unknown): error is MemoryApiError => error instanceof MemoryApiError && error.status < 500

/** Why it did not happen, or that nobody can say whether it did. */
export function failureWords(action: EntryAction, error: unknown): string {
  const kept = action.type === "save" ? " Your text is still here." : ""
  if (error instanceof MemoryApiError && error.code === "version_conflict") {
    return `It was not ${done(action)}: the entry changed after you read it.${kept}`
  }
  if (refused(error)) return `It was not ${done(action)}. ${error.message}${kept}`
  return `The gateway did not answer, so it may not have been ${done(action)}.${kept}`
}

/** The detail with the entry as a change answered it, until it is read again. */
export function patched(old: MemoryDetailWire, entry: MemoryEntryWire): MemoryDetailWire {
  const archived = entry.archivedAt !== null
  if (archived === (old.entry.archivedAt !== null)) return { ...old, entry }
  const writes = old.can.edit
  return { ...old, entry, can: { ...old.can, archive: writes && !archived, pin: writes && !archived, restore: writes && archived, delete: false } }
}

/** Takes a deleted entry's words out of every list already read, rather than leaving them up until the next answer. */
function drop(client: QueryClient, id: string): void {
  const without = (page: MemoryListWire): MemoryListWire => ({ ...page, entries: page.entries.filter((entry) => entry.id !== id) })
  client.setQueriesData<InfiniteData<MemoryListWire>>({ queryKey: ["memory", "list"] }, (data) => data && { ...data, pages: data.pages.map(without) })
  client.setQueriesData<MemoryListWire>({ queryKey: ["memory", "search"] }, (data) => data && without(data))
}

async function succeeded(client: QueryClient, { viewer, id, action, from }: Sent, answer: Answer): Promise<void> {
  // A read still on its way may have been asked before the change, and would put the old entry back.
  await client.cancelQueries({ queryKey: entryKey(id), exact: true })
  const deleted = action.type === "delete"
  // The words of a deleted entry are not repeated.
  let named: string | undefined
  if (deleted) {
    keepEdit(viewer, id, null)
    drop(client, id)
    client.removeQueries({ queryKey: entryKey(id), exact: true })
  } else {
    const { entry } = answer as { entry: MemoryEntryWire }
    named = entry.text
    client.setQueryData<MemoryDetailWire>(entryKey(id), (old) => old && patched(old, entry))
    if (action.type === "save") settleEdit(viewer, id, action.patch, entry)
  }
  const store = deleted ? from : (answer as { entry: MemoryEntryWire }).entry.store
  record(viewer, { entryId: id, ok: true, words: successWords(action), about: named, deleted, store })
  refreshMemory(client)
}

interface Sent {
  viewer: string
  id: string
  action: EntryAction
  about?: string
  /** The store the entry was in when the change was asked for. */
  from?: string
  /** A save went out while an earlier one was still owed a read. */
  owing?: boolean
}

/** A save that was not made leaves nothing in the draft that only says what the entry does. */
async function settleUnsaved(client: QueryClient, { viewer, id, owing }: Sent, error: unknown): Promise<void> {
  const cached = client.getQueryData<MemoryDetailWire>(entryKey(id))?.entry
  if (refused(error)) return refusedEdit(viewer, id, owing === true, error.current, cached)
  // It may have been made all the same, which the next read says (use-entry.ts). One is asked for before the save counts
  // as answered, so what is offered then goes by it.
  unansweredEdit(viewer, id, cached)
  await client.refetchQueries({ queryKey: entryKey(id), exact: true })
}

/** What the gateway wants answered before it moves an entry out of a private store, or null for any other refusal. */
function asked(action: EntryAction, error: unknown): MoveAsk | null {
  if (action.type !== "move" || !(error instanceof MemoryApiError) || error.code !== "confirm_move") return null
  return { store: action.store, storeName: action.storeName, fromName: action.fromName ?? "", readers: error.readers ?? [], otherReaders: error.otherReaders ?? 0 }
}

async function failed(client: QueryClient, sent: Sent, error: unknown): Promise<void> {
  const { viewer, id, action, about, from: store } = sent
  const ask = asked(action, error)
  // Nothing was changed and nothing is out of date: it is a question.
  if (ask) return record(viewer, { entryId: id, ok: false, words: "It was not moved: confirm who will be able to read it first.", about, store, ask })
  const current = error instanceof MemoryApiError ? error.current : undefined
  if (current) {
    await client.cancelQueries({ queryKey: entryKey(id), exact: true })
    client.setQueryData<MemoryDetailWire>(entryKey(id), (old) => old && patched(old, current))
  }
  if (action.type === "save") await settleUnsaved(client, sent, error)
  record(viewer, { entryId: id, ok: false, words: failureWords(action, error), about, store })
  // The entry, or what may be done to it, is not what the page thought.
  refreshMemory(client)
}

/** Sends the change, or null when one for this entry is already on its way. */
export function sendAction(client: QueryClient, sent: Sent): Promise<boolean> | null {
  const { viewer, id, action } = sent
  const mutationKey = actionKey(id)
  if (client.isMutating({ mutationKey, exact: true }) > 0) return null
  forget(viewer, id)
  const out = action.type === "save" ? { ...sent, owing: sentEdit(viewer, id, action.patch) } : sent
  // A read on its way could be answered "no such entry" while the delete is still to be.
  if (action.type === "delete") void client.cancelQueries({ queryKey: entryKey(id), exact: true })
  const mutation = client.getMutationCache().build<Answer, unknown, EntryAction, unknown>(client, {
    mutationKey,
    mutationFn: () => request(id, action),
    onSuccess: (answer) => succeeded(client, out, answer),
    onError: (error) => failed(client, out, error),
  })
  return mutation.execute(action).then(() => true, () => false)
}

/** What is on its way for this entry, and how to send the next. The caller is keyed by the entry's id. */
export function useEntryActions(viewer: string, id: string) {
  const client = useQueryClient()
  const pending = useMutationState({
    filters: { mutationKey: actionKey(id), exact: true, status: "pending" },
    select: (mutation) => mutation.state.variables as EntryAction,
  })[0] ?? null
  return { pending, send: (action: EntryAction, about?: string, from?: string) => sendAction(client, { viewer, id, action, about, from }) }
}
