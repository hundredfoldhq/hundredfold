/** What the notes helper does with each message. It holds the documents, and nothing else: no database, no secret. */
import * as Y from "yjs"
import type { Stated } from "./change-record.js"
import { append } from "./change-values.js"
import { composeNote } from "./helper-compose.js"
import { forwardLate } from "./forward.js"
import { partsOf } from "./record-codec.js"
import { compress, NoteHistory, uncompress, Watched } from "./helper-history.js"
import { NoteDoc, type Log } from "./helper-note.js"
import type { Answer, Kind, Results, ToHelper } from "./helper-protocol.js"
import { undoRecords } from "./helper-undo.js"
import { drawnVersion, WORKS, type Works } from "./helper-works.js"
import { searchText, type SearchText } from "./live-words.js"
import type { AfterUpdate } from "./live-types.js"
import { restoreState, TooMuchToRestore } from "./restore.js"
import { dropEmptyMarks } from "./tidy.js"

export interface EngineOptions {
  /** The step for words that arrive late: `forwardLate` unless another is given. */
  afterUpdate?: AfterUpdate
  works?: Works
  /** A client id for what code writes, asked for at each load: a random one unless it is given. */
  writer?: () => number
}

type Of<K extends Kind> = ToHelper & { kind: K }
type Handlers = { [K in Exclude<Kind, "load" | "drop" | "clean" | "draw" | "compose">]: (held: Held, message: Of<K>) => Results[K] }

interface Held {
  doc: NoteDoc
  history: NoteHistory
}

export class Engine {
  private readonly notes = new Map<string, Held>()
  private readonly works: Works
  private readonly options: EngineOptions

  constructor(private readonly log: Log, given: EngineOptions = {}) {
    this.options = { afterUpdate: forwardLate, ...given }
    this.works = given.works ?? WORKS
  }

  /** One message, answered. A fault of the helper's own drops the note, whose document can no longer be trusted. */
  answer(id: number, message: ToHelper): Answer {
    const before = process.cpuUsage()
    const measured = (): { id: number; ms: number; heap: number } => {
      const { user, system } = process.cpuUsage(before)
      return { id, ms: (user + system) / 1000, heap: process.memoryUsage().heapUsed }
    }
    try {
      return { result: this.handle(message), ...measured() }
    } catch (error) {
      this.notes.delete(message.note)
      return { failed: String(error), ...measured() }
    }
  }

  private handle(message: ToHelper): Results[Kind] {
    if (message.kind === "load") return this.load(message)
    if (message.kind === "drop") {
      this.notes.delete(message.note)
      return {}
    }
    if (message.kind === "clean") return clean(message)
    if (message.kind === "draw") return draw(message)
    if (message.kind === "compose") return composeNote(message.note, message.request, this.log)
    const held = this.notes.get(message.note)
    if (!held) throw new Error(`Note ${message.note} has not been loaded`)
    const handle = this.handlers[message.kind] as (held: Held, message: ToHelper) => Results[Kind]
    return handle(held, message)
  }

  private load({ note, parts, traces, words }: Of<"load">): Results["load"] {
    this.notes.delete(note)
    let doc: NoteDoc
    try {
      doc = new NoteDoc(note, parts, this.log, this.options.writer)
    } catch (error) {
      return { unsound: String(error) }
    }
    this.notes.set(note, { doc, history: new NoteHistory(traces, this.log, () => doc.blocks()) })
    return doc.seen(words)
  }

  /** What each message does to a note the helper holds. */
  private readonly handlers: Handlers = {
    sync: ({ doc }, { stateVector }) => ({ ...doc.seen(), update: doc.diff(stateVector) }),
    apply: (held, message) => this.apply(held, message),
    save: (held, message) => this.save(held, message),
    read: ({ doc }, message) => this.read(doc, message),
    repair: (held, message) => this.repair(held, message),
    close: ({ history }, { changes }) => ({ records: history.close(changes) }),
    undo: (held, message) => this.undo(held, message),
    restore: (held, message) => this.restore(held, message),
    tidy: ({ doc }) => this.tidy(doc),
    version: ({ doc }, message) => this.version(doc, message),
    words: ({ doc }) => doc.seen(true),
  }

  /** A refused update that was applied is in the document, which is dropped: the gateway has it loaded again. */
  private apply({ doc, history }: Held, message: Of<"apply">): Results["apply"] {
    const recording = history.recording(message.change, message.by)
    const applied = doc.apply({ ...message, recording }, this.options.afterUpdate)
    if ("refused" in applied && applied.dropped) this.notes.delete(message.note)
    if ("refused" in applied || "waits" in applied) return applied
    return { ...applied, ...history.took(message.change, recording.of), ...doc.seen(message.words) }
  }

  private save({ doc, history }: Held, { by, work, heavy, words }: Of<"save">): Results["save"] {
    // A save of a mended copy would carry the mending as part of its change.
    if (doc.broken()) return { refused: "busy" }
    const write = this.works.writes[work.name]
    if (!write) throw new Error(`There is no work ${work.name}`)
    const { recorder, stated } = recorded()
    const partOf = { late: { recorder }, copied: [] }
    // The work writes a copy, so what it throws leaves the document untouched. Anything else drops the note.
    let threw = false
    let done
    try {
      done = doc.commit({ heavy, partOf }, (copy) => {
        try {
          const written = write(copy, work.data)
          stated.copies.push(...(written.stated?.copies ?? []))
          stated.replaced.push(...(written.stated?.replaced ?? []))
          return written
        } catch (error) {
          threw = true
          throw error
        }
      })
    } catch (error) {
      if (!threw) throw error
      return { threw: error }
    }
    const { admitted, result } = done
    // What was forked from the note needs nothing the note lacks.
    if ("waiting" in admitted) return { refused: "unreadable" }
    if ("refused" in admitted) return { refused: admitted.refused }
    return { made: admitted.made, result: result.result, history: history.written(recorder, by), ...doc.seen(words) }
  }

  private read(doc: NoteDoc, { work }: Of<"read">): Results["read"] {
    const read = this.works.reads[work.name]
    if (!read) throw new Error(`There is no work ${work.name}`)
    const copy = doc.copy()
    try {
      return { result: read(copy, work.data), ...doc.seen() }
    } catch (error) {
      return { threw: error }
    }
  }

  private repair({ doc, history }: Held, { breaks, words }: Of<"repair">): Results["repair"] {
    const { recorder, stated } = recorded()
    const made = doc.mend(breaks, recorder, stated)
    return { made, history: made.length ? history.written(recorder, undefined) : undefined, ...doc.seen(words) }
  }

  private undo({ doc, history }: Held, { by, target, later, earlier, watch, words }: Of<"undo">): Results["undo"] {
    const undone = undoRecords(doc, { target, later, earlier }, this.log)
    if (!("made" in undone)) return undone
    const { made, records, left, exact } = undone
    const kept = records.flatMap((record) => history.made(record, by, true) ?? [])
    return { made, history: kept, left, exact, ...doc.found(() => history.all(), watch), ...doc.seen(words) }
  }

  private restore({ doc, history }: Held, { by, state, parts, watch, words }: Of<"restore">): Results["restore"] {
    const { recorder, stated } = recorded()
    // Never refused for the size it leaves the note at: it puts back what the note held.
    let admitted
    try {
      ({ admitted } = doc.commit({ unbounded: true, partOf: { late: { recorder }, copied: [] } }, (copy) => {
        append(stated.copies, restoreState(copy, uncompress(state, parts)).copies)
      }))
    } catch (error) {
      if (error instanceof TooMuchToRestore) return { refused: "oversize" }
      throw error
    }
    if (!("made" in admitted)) return { refused: "refused" in admitted ? admitted.refused : "unreadable" }
    const kept = history.written(recorder, by, true)
    return { made: admitted.made, history: kept, ...doc.found(() => history.all(), watch), ...doc.seen(words) }
  }

  private tidy(doc: NoteDoc): Results["tidy"] {
    const { admitted } = doc.commit({ unbounded: true }, dropEmptyMarks)
    if (!("made" in admitted)) throw new Error("The note could not be tidied")
    return { made: admitted.made, ...doc.seen() }
  }

  private version(doc: NoteDoc, { keep, mend }: Of<"version">): Results["version"] {
    const state = doc.version() ?? (mend ? doc.mended() : undefined)
    if (!state || !keep) return { ...doc.seen(), state }
    // Read with the words for search, which also name the files.
    const { words, ...seen } = doc.seen(true)
    return { ...seen, state: compress(state), files: words?.files ?? [] }
  }
}

/** Nothing where they cannot be read: the version is put back all the same, and the note is left marked as behind. */
function wordsOf(doc: Y.Doc): SearchText | undefined {
  try {
    return searchText(doc)
  } catch {
    return undefined
  }
}

function clean({ state, parts }: Of<"clean">): Results["clean"] {
  const doc = new Y.Doc()
  for (const part of partsOf(state, parts)) Y.applyUpdate(doc, part)
  dropEmptyMarks(doc)
  return { state: compress(Y.encodeStateAsUpdate(doc)), words: wordsOf(doc) }
}

/** Caught here: a version that cannot be drawn says nothing against the note, which may be loaded. */
function draw({ note, state, parts }: Of<"draw">): Results["draw"] {
  try {
    const doc = new Y.Doc()
    for (const part of partsOf(state, parts)) Y.applyUpdate(doc, part)
    return drawnVersion(doc, note)
  } catch {
    return { unreadable: true }
  }
}

/** A recorder of one write by code, told of the copies it says it made. */
function recorded(): { recorder: Watched; stated: Stated } {
  const stated: Stated = { copies: [], replaced: [] }
  return { recorder: new Watched(stated), stated }
}
