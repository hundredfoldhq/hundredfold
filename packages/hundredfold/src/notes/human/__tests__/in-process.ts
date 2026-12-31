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
import type { FromHelper } from "../helper-protocol.js"
import { WORKS, type NamedRead, type NamedWrite, type Works } from "../helper-works.js"
import { createLiveNotes, type LiveNotes } from "../live.js"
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

/** One helper in this process. `end` ends it as a crash or a kill would. */
export interface Running extends HelperLink {
  end(how: Ended): void
}

function running(options: EngineOptions): Running {
  let hear: (from: FromHelper) => void = () => {}
  let ended: (how: Ended) => void = () => {}
  let over = false
  const engine = new Engine((log) => logger.warn(log), { works: TEST_WORKS, ...options })
  const end = (how: Ended): void => {
    if (over) return
    over = true
    queueMicrotask(() => ended(how))
  }
  return {
    send(message) {
      const sent = structuredClone(message)
      queueMicrotask(() => {
        if (over) return
        const answer = engine.answer(sent.id, sent)
        hear(structuredClone(answer))
      })
    },
    listen(message, gone) {
      hear = message
      ended = gone
    },
    kill: () => end("killed"),
    end,
  }
}

export function inProcess(options: EngineOptions = {}, started: Running[] = []): StartHelper {
  return () => {
    const one = running(options)
    started.push(one)
    return one
  }
}

export const testNotes = (db: Database, options: EngineOptions = {}): LiveNotes =>
  createLiveNotes(db, { helper: inProcess(options) })
