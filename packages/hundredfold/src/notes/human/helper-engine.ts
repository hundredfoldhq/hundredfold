/** What the notes helper does with each message. It holds the documents, and nothing else: no database, no secret. */
import { forwardLate } from "./forward.js"
import { NoteDoc, type Log } from "./helper-note.js"
import type { Answer, Kind, Results, ToHelper } from "./helper-protocol.js"
import { WORKS, type Works } from "./helper-works.js"
import type { AfterUpdate } from "./live-types.js"

export interface EngineOptions {
  /** The step for words that arrive late: `forwardLate` unless another is given. */
  afterUpdate?: AfterUpdate
  works?: Works
}

type Of<K extends Kind> = ToHelper & { kind: K }

export class Engine {
  private readonly notes = new Map<string, NoteDoc>()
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
    const doc = this.notes.get(message.note)
    if (!doc) throw new Error(`Note ${message.note} has not been loaded`)
    return this.on(doc, message)
  }

  private load({ note, parts, words }: Of<"load">): Results["load"] {
    this.notes.delete(note)
    let doc: NoteDoc
    try {
      doc = new NoteDoc(note, parts, this.log)
    } catch (error) {
      return { unsound: String(error) }
    }
    this.notes.set(note, doc)
    return doc.seen(words)
  }

  private on(doc: NoteDoc, message: Exclude<ToHelper, { kind: "load" | "drop" }>): Results[Kind] {
    switch (message.kind) {
      case "sync":
        return { ...doc.seen(), update: doc.diff(message.stateVector) }
      case "apply":
        return this.apply(doc, message)
      case "save":
        return this.save(doc, message)
      case "read":
        return this.read(doc, message)
      case "repair": {
        const made = doc.mend(message.breaks)
        return { made, ...doc.seen(message.words) }
      }
      case "version":
        return { ...doc.seen(), state: doc.version() }
      case "words":
        return doc.seen(true)
    }
  }

  /** A refused update that was applied is in the document, which is dropped: the gateway has it loaded again. */
  private apply(doc: NoteDoc, message: Of<"apply">): Results["apply"] {
    const applied = doc.apply(message, this.options.afterUpdate)
    if ("refused" in applied && applied.dropped) this.notes.delete(message.note)
    if ("refused" in applied || "waits" in applied) return applied
    return { ...applied, ...doc.seen(message.words) }
  }

  private save(doc: NoteDoc, { work, heavy, words }: Of<"save">): Results["save"] {
    // A save of a mended copy would carry the mending as part of its change.
    if (doc.broken()) return { refused: "busy" }
    const write = this.works.writes[work.name]
    if (!write) throw new Error(`There is no work ${work.name}`)
    // The work writes a copy, so what it throws leaves the document untouched. Anything else drops the note.
    let threw = false
    let done
    try {
      done = doc.commit({ heavy }, (copy) => {
        try {
          return write(copy, work.data)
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
    return { made: admitted.made, result: result.result, ...doc.seen(words) }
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
}
