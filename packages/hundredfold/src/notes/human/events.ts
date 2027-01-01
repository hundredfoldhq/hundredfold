/**
 * `human-notes:changed` (specs/025-notes-canvas/contracts/gateway.md, "Events"), which goes to nobody who may not read the
 * note. Both feeds that sort by reader, the operator's and the board members', send what this answers and nothing of the
 * event itself.
 */
import type { Database } from "better-sqlite3"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { noteAccess } from "./access.js"

export const HUMAN_NOTES_CHANGED = "human-notes:changed"

export type NoteAction = "made" | "updated" | "deleted" | "restored" | "purged"

const watchers = new Set<(id: string) => void>()

/** Told of every note that has changed, before anybody else is, so that an open page of it is judged again at once. */
export function onNoteChanged(watch: (id: string) => void): () => void {
  watchers.add(watch)
  return () => void watchers.delete(watch)
}

export function tellNoteChanged(emit: GatewayEmit, id: string, action: NoteAction, had: readonly string[] = []): void {
  for (const watch of watchers) watch(id)
  // `gone` is for the feeds alone: who is told that the note is gone, if they may no longer read it.
  emit(HUMAN_NOTES_CHANGED, { id, action, ...(had.length > 0 ? { gone: had } : {}) })
}

/** What whoever holds these person slots is told of the event, or null. */
export function noteEventFor(db: Database, slots: readonly string[], payload: unknown): { id: string; action: string } | null {
  const { id, action, gone } = (payload ?? {}) as { id?: unknown; action?: unknown; gone?: unknown }
  if (typeof id !== "string" || typeof action !== "string") return null
  if (noteAccess(db, { kind: "person", slots }, id) !== "none") return { id, action }
  return Array.isArray(gone) && slots.some((slot) => gone.includes(slot)) ? { id, action: "gone" } : null
}
