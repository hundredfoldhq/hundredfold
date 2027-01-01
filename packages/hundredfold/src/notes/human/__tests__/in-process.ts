/**
 * The notes helper run in the test's own process: the same engine and the same messages, each cloned both ways as a
 * process boundary would, so that nothing crosses that could not. Work a test writes as a function is kept here and
 * named in the message.
 */
import type { Database } from "better-sqlite3"
import * as Y from "yjs"
import { logger } from "../../../shared/logger.js"
import { Engine, type EngineOptions } from "../helper-engine.js"
import type { Ended, HelperLink, StartHelper } from "../helper-host.js"
import type { Answer, FromHelper, ToHelper } from "../helper-protocol.js"
import { WORKS, type NamedRead, type NamedWrite, type Works } from "../helper-works.js"
import { createLiveNotes, type LiveNotes, type LiveOptions } from "../live.js"
import type { Written } from "../live-types.js"

const reads = new Map<number, (copy: Y.Doc) => unknown>()
const writes = new Map<number, (copy: Y.Doc) => Written<unknown>>()
let named = 0

export function reading<T>(work: (copy: Y.Doc) => T): NamedRead<T> {
  reads.set(++named, work)
  return { name: "test", data: named }
}

export function writing<T>(work: (copy: Y.Doc) => Written<T>): NamedWrite<T> {
  writes.set(++named, work)
  return { name: "test", data: named }
}

const TEST_WORKS: Works = {
  reads: { ...WORKS.reads, test: (copy, id) => reads.get(id as number)!(copy) },
  writes: { ...WORKS.writes, test: (copy, id) => writes.get(id as number)!(copy) },
}

/** What a test has the helper do that a real one might. */
export interface Faults {
  /** Ends the helper instead of doing this, or once it is done and before it has answered. */
  dies?: (message: ToHelper) => { how: Ended; after?: boolean } | undefined
  /** What the helper says this message took, in place of what it did. */
  takes?: (message: ToHelper) => number | undefined
  /** How full the helper says its heap is after this message, in bytes. */
  holds?: (message: ToHelper) => number | undefined
  /** Told of every message taken. */
  sees?: (message: ToHelper) => void
  /** How long the answer is in coming, on the test's clock, with what follows waiting its turn. */
  lasts?: (message: ToHelper) => number | undefined
}

/** One helper in this process. `end` ends it as a crash or a kill would. */
export interface Running extends HelperLink {
  end(how: Ended): void
  /** Answers given by nobody any more: each is delivered when called. */
  late: (() => void)[]
}

function running(options: EngineOptions & Faults): Running {
  let hear: (from: FromHelper) => void = () => {}
  let ended: (how: Ended) => void = () => {}
  let over = false
  const engine = new Engine((log) => logger.warn(log), { works: TEST_WORKS, ...options })
  const end = (how: Ended): void => {
    if (over) return
    over = true
    queueMicrotask(() => ended(how))
  }
  const late: (() => void)[] = []
  /** Sent while an answer is still in coming. */
  const behind: (ToHelper & { id: number })[] = []
  let busy = false
  const after = (ms: number, given: Answer): void => {
    busy = true
    setTimeout(() => {
      busy = false
      if (over) return
      hear(given)
      for (const next of behind.splice(0)) take(next)
    }, ms)
  }
  const take = (sent: ToHelper & { id: number }): void => {
    if (over) return
    if (busy) return void behind.push(sent)
    const death = options.dies?.(sent)
    if (death && !death.after) return end(death.how)
    options.sees?.(sent)
    const answer: Answer = engine.answer(sent.id, sent)
    let given: Answer
    try {
      const [ms, heap] = [options.takes?.(sent) ?? answer.ms, options.holds?.(sent) ?? answer.heap]
      given = structuredClone({ ...answer, ms, heap })
    } catch (error) {
      given = { id: answer.id, ms: answer.ms, heap: answer.heap, failed: String(error) }
    }
    const lasts = options.lasts?.(sent)
    if (lasts && !death) return after(lasts, given)
    if (!death) return hear(given)
    late.push(() => hear(given))
    end(death.how)
  }
  return {
    late,
    send(message) {
      const sent = structuredClone(message)
      queueMicrotask(() => take(sent))
    },
    listen(message, gone) {
      hear = message
      ended = gone
      queueMicrotask(() => void (over || hear({ ready: true })))
    },
    kill: () => end("killed"),
    end,
  }
}

export function inProcess(options: EngineOptions & Faults = {}, started: Running[] = []): StartHelper {
  return () => {
    const one = running(options)
    started.push(one)
    return one
  }
}

export const testNotes = (
  db: Database, options: EngineOptions & Faults & Pick<LiveOptions, "changed"> = {}, started?: Running[],
): LiveNotes => createLiveNotes(db, { helper: inProcess(options, started), changed: options.changed })
