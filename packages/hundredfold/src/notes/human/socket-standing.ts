/**
 * Where whoever is at the end of a live connection stands with its note now, and what closes it if they may not have it
 * (specs/025-notes-canvas: FR-019, SC-010). `access.ts` is the judge; this says which close code its answer is.
 */
import type { Database } from "better-sqlite3"
import { NOTE_CLOSE } from "../../shared/gateway-events.js"
import { logger } from "../../shared/logger.js"
import { noteAccess } from "./access.js"
import { isDeleted, writerOf } from "./note-rows.js"
import type { Who } from "./socket-who.js"

/** "Try again later": the page keeps its document and connects again. */
export const BUSY_CLOSE = 1013

export type Standing = { edit: boolean; writer: string } | { close: number }

export interface Judging {
  db: () => Database
  notesEnabled: () => boolean
}

function judge({ db, notesEnabled }: Judging, who: Who, noteId: string): Standing {
  const slots = who.slots()
  if (slots === null) return { close: NOTE_CLOSE.signedOut }
  if (!notesEnabled() || slots.length === 0) return { close: NOTE_CLOSE.denied }
  const access = noteAccess(db(), { kind: "person", slots }, noteId)
  if (access === "none") return { close: NOTE_CLOSE.denied }
  // Only the owner still has anything of a deleted note, and they are told that it is one they can restore.
  if (isDeleted(db(), noteId)) return { close: NOTE_CLOSE.deleted }
  return { edit: access !== "read", writer: writerOf(slots) }
}

/** What cannot be asked is not given. */
export function standingOf(gateway: Judging, who: Who, noteId: string): Standing {
  try {
    return judge(gateway, who, noteId)
  } catch (error) {
    logger.warn(`Asking about access to note ${noteId} failed: ${String(error)}`)
    return { close: BUSY_CLOSE }
  }
}
