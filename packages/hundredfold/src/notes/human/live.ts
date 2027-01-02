/**
 * The gateway's live notes (specs/025-notes-canvas: plan.md P4). Every write to a note goes through here to the notes
 * helper, a process of its own and the only place a note's document is ever open, and what the helper made of it is held
 * here, written to the database within a quarter of a second and told to whoever listens.
 *
 * THIS MODULE DOES NOT DECIDE WHO MAY REACH A NOTE. A caller asks `access.ts` before it opens one, and hands in `may`,
 * which asks again, with each thing it does.
 *
 * The gateway never reads a note's stored bytes: it hands them to the helper, and stores and sends on what the helper
 * answers with. The document never leaves the helper, which makes its one way in the only one. What code writes is
 * committed before anybody hears of it, so that no page can send it back in as its own. What a person types is told at
 * once: a gateway that stops within the quarter second can get it back from another page, under that page's name.
 *
 * A helper that ends, or is ended for taking too long or too much memory, costs no accepted word: the next is given the
 * notes again from what is stored and what waits to be.
 */
import type { Database } from "better-sqlite3"
import { logger } from "../../shared/logger.js"
import { forkHelper, HelperHost, type StartHelper } from "./helper-host.js"
import { purgeHistory, sweepHistory } from "./history-store.js"
import { composer } from "./live-compose.js"
import { Guard } from "./live-guard.js"
import { HistoryNote } from "./live-history.js"
import { countedAs, type Note, type Shared } from "./live-note.js"
import { noteExists } from "./live-store.js"
import type {
  Applied, Arrival, Author, ChangeEntry, Listener, LiveNote, LiveNotes, Refusal, Returned, Undid, NotUndone, VersionEntry, SeenVersion, WriteKind,
} from "./live-types.js"
import type { NamedRead, NamedWrite } from "./helper-works.js"

export { copyContent } from "./live-copy.js"
export {
  agentReadOfNote, agentSaveOfNote, agentStartOfNote, contentOfNote, copyOfNote, exportOfNote, markdownOfNote, startOfNote, titleOfNote,
  type AgentRead, type AgentSave, type AgentStarted, type AgentWrote, type DrawnNote, type NoteContent, type NamedRead,
  type NamedWrite,
} from "./helper-works.js"
export type * from "./live-types.js"

/** What the documents one person's connections hold open may take, as stored. */
const MAX_OPEN_BYTES = 64 * 1024 * 1024
/** A heap that is high stays so until it is collected: notes are not dropped again for that for this long. */
const RELIEVE_EVERY_MS = 10_000
/** How long the helper runs with no note open. */
const IDLE_MS = 10_000
/** How long a stop leaves the helper with what it has in hand. The gateway's whole stop is given only a few seconds. */
const STOP_GRACE_MS = 1_500
/** How often what is past its time is dropped from the histories. */
const SWEEP_EVERY_MS = 24 * 60 * 60_000

export interface LiveOptions {
  /** How the helper is started: by default the built one, as a process. */
  helper?: StartHelper
  /** Told when what a list shows of a note, read off its document, has been stored anew. */
  changed?: (noteId: string) => void
}

/** One caller's hold on a note. */
class Hold implements LiveNote {
  private released = false
  private readonly off = new Set<() => void>()

  constructor(private readonly held: HistoryNote) {
    held.hold()
  }

  private get note(): HistoryNote {
    this.check()
    if (this.held.gone) throw new Error(`Note ${this.held.id} has been let go`)
    return this.held
  }

  private check(): void {
    if (this.released) throw new Error(`This hold on note ${this.held.id} has been released`)
  }

  get id(): string {
    return this.held.id
  }

  stateVector = async (by: Author): Promise<{ stateVector: Uint8Array } | { refused: Refusal }> => this.note.stateOf(by)

  diff = async (by: Author, may: () => boolean, stateVector?: Uint8Array):
    Promise<{ update: Uint8Array; stateVector: Uint8Array } | { refused: Refusal }> =>
    this.note.diff(by, may, stateVector)

  listen(listener: Listener, by?: Author): () => void {
    const off = this.note.listen(listener, by)
    this.off.add(off)
    return off
  }

  apply = async (update: Uint8Array, by: Author, how: Arrival = {}): Promise<Applied> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.apply(update, by, how)
  }

  read = async <T>(by: Author, work: NamedRead<T>, may: () => boolean): Promise<{ result: T } | { refused: Refusal }> =>
    this.note.read(by, work, may)

  write = async <T>(by: Author, work: NamedWrite<T>, may: () => boolean, kind?: WriteKind):
    Promise<Applied & { result?: T }> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.write(by, work, may, kind)
  }

  get document(): number {
    return this.held.document
  }

  changes = (may: () => boolean, since: string): ChangeEntry[] | undefined => this.note.changes(may, since)

  versions = (may: () => boolean, since: string): VersionEntry[] | undefined => this.note.versions(may, since)

  look = (versionId: string, by: Author, may: () => boolean, since: string): Promise<SeenVersion | undefined> =>
    this.note.look(versionId, by, may, since)

  unplaced = (by: Author, may: () => boolean, since: string): Returned[] | undefined => this.note.unplaced(by, may, since)

  dismiss = (id: string, by: Author, may: () => boolean, since: string): boolean => this.note.dismiss(id, by, may, since)

  undo = async (changeId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | { refused: Refusal } | NotUndone | undefined> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.undo(changeId, by, may, since)
  }

  restore = async (versionId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | { refused: Refusal } | undefined> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.restore(versionId, by, may, since)
  }

  cut = async (by: Author, give: (since: string) => void): Promise<{ since: string } | { refused: Refusal }> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.cut(by, give)
  }

  recordFiles = async (by: Author): Promise<{ recorded: true } | { refused: Refusal }> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.recordFiles(by)
  }

  settled = async (): Promise<void> => {
    this.check()
    if (!this.held.gone) await this.held.settled()
  }

  release(): void {
    if (this.released) return
    this.released = true
    for (const off of this.off) off()
    if (!this.held.gone) this.held.unhold()
  }
}

/** The quietest quarter of those the helper holds. The newest is the one at hand. */
function shedQuietest(notes: Note[]): void {
  const held = notes.filter((note) => note.heldSize).sort((a, b) => a.used - b.used)
  for (const note of held.slice(0, Math.max(1, held.length >> 2)).slice(0, held.length - 1)) note.shed()
}

/** Whether this note fits beside the others this person holds open. */
function roomBeside(notes: Note[], person: string, asked: Note): boolean {
  const beside = notes.reduce((sum, note) => sum + (note === asked ? 0 : note.openFor(person)), 0)
  return beside + asked.bytes <= MAX_OPEN_BYTES
}

/** Sheds the quietest notes, no more often than a high heap can be collected. */
function relief(notes: ReadonlyMap<string, Note>): () => void {
  let relieved = -Infinity
  return () => {
    if (Date.now() - relieved < RELIEVE_EVERY_MS) return
    relieved = Date.now()
    shedQuietest([...notes.values()])
  }
}

/** Drops what is past its time now and once a day from now, until the answer is called. */
function sweeping(db: Database, log: (message: string) => void): () => void {
  const sweep = (): void => {
    try {
      sweepHistory(db)
    } catch (error) {
      log(`Old note history could not be dropped: ${String(error)}`)
    }
  }
  sweep()
  const timer = setInterval(sweep, SWEEP_EVERY_MS)
  timer.unref()
  return () => clearInterval(timer)
}

/** As `changed`, whose failure is not the note's. */
const telling = (changed: LiveOptions["changed"], log: (message: string) => void) => (noteId: string): void => {
  try {
    changed?.(noteId)
  } catch (error) {
    log(`Telling of a change to note ${noteId} failed: ${String(error)}`)
  }
}

/** Writes and lets go of every note, then ends the helper. One still busy after the grace is ended first. */
async function closeAll(notes: ReadonlyMap<string, Note>, host: HelperHost): Promise<void> {
  // What it has not answered was never told as saved.
  const overdue = setTimeout(() => {
    host.mayStart = false
    host.shutdown()
  }, STOP_GRACE_MS)
  await Promise.all([...notes.values()].map((note) => note.close()))
  clearTimeout(overdue)
  host.shutdown()
  host.mayStart = true
}

/** With no note open and nothing being composed, the helper is stopped in a little while. */
function resting(host: HelperHost, notes: ReadonlyMap<string, unknown>) {
  let idle: NodeJS.Timeout | undefined
  let composing = 0
  const wake = (): void => clearTimeout(idle)
  const soon = (): void => {
    if (notes.size || composing) return
    wake()
    idle = setTimeout(() => host.stop(), IDLE_MS)
    idle.unref()
  }
  /** Work that needs the helper and opens no note. */
  const after = async <T>(work: () => Promise<T>): Promise<T> => {
    wake()
    composing++
    try {
      return await work()
    } finally {
      composing--
      soon()
    }
  }
  return { wake, soon, after }
}

export function createLiveNotes(db: Database, options: LiveOptions = {}): LiveNotes {
  const notes = new Map<string, HistoryNote>()
  const log = (message: string): void => void logger.warn(message)
  const host = new HelperHost(options.helper ?? forkHelper(), log)
  const stopSweeping = sweeping(db, log)
  const rest = resting(host, notes)
  const shared: Shared = {
    db,
    host,
    guard: new Guard(log),
    stopPerson(person) {
      for (const note of notes.values()) note.stop((by) => by !== undefined && countedAs(by) === person, "spent")
    },
    changed: telling(options.changed, log),
    relieve: relief(notes),
    roomToOpen: (person, asked) => roomBeside([...notes.values()], person, asked),
    forget(noteId) {
      notes.delete(noteId)
      rest.soon()
    },
  }
  const composing = composer(shared)
  return {
    compose: (by, request) => rest.after(() => composing(countedAs(by), request)),
    open(noteId) {
      let note = notes.get(noteId)
      if (!note) {
        if (!noteExists(db, noteId)) throw new Error(`There is no note ${noteId}`)
        rest.wake()
        note = new HistoryNote(shared, noteId)
        notes.set(noteId, note)
      }
      return new Hold(note)
    },
    discard(noteId) {
      notes.get(noteId)?.discard()
      purgeHistory(db, noteId)
    },
    async close() {
      await closeAll(notes, host)
      rest.wake()
      stopSweeping()
    },
  }
}
