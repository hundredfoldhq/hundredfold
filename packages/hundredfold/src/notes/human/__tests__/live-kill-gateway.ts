/**
 * The process the kill test stops: one note's live document on a real database, spoken to by its parent in place of
 * the live connection. Bundled and run by `live-kill.test.ts`.
 */
import Database from "better-sqlite3"
import { forwardLate } from "../forward.js"
import type { Aftermath } from "../live-types.js"
import { createLiveNotes, type Applied, type Listener, type LiveOptions } from "../live.js"

const [file, noteId, dieAt] = process.argv.slice(2)
const db = new Database(file)
db.pragma("busy_timeout = 10000")

/** A write that kills the process where it stands: what comes before it has been applied, and nothing after. */
const die: Aftermath["writes"][number] = {
  by: { person: "user:0" },
  write: () => {
    process.kill(process.pid, "SIGKILL")
    return { copies: [], replaced: [] }
  },
}

/** Asked to, it dies among the writes for late words, before the one numbered `dieAt`. */
const options: LiveOptions = dieAt === undefined ? {} : {
  afterUpdate: (arrived) => {
    const done = forwardLate(arrived)
    done?.writes.splice(Number(dieAt), 0, die)
    return done
  },
}
const note = createLiveNotes(db, options).open(noteId)

const send = (message: object): void => void process.send!(message)
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")

/** One for each page. */
const connections: Listener[] = [{}, {}]

note.listen({
  changed: (update, from) => send({ type: "changed", update: text(update), from: from && connections.indexOf(from) }),
  saved: (seq) => send({ type: "saved", seq }),
})

interface Sent {
  page: number
  number: number
  update: string
  oneAction?: boolean
}

process.on("message", ({ page, number, update, oneAction }: Sent) => {
  const answer = (result: Applied): void => send({ type: "applied", page, number, result })
  const how = { from: connections[page], applied: answer, oneAction }
  answer(note.apply(Buffer.from(update, "base64"), { person: `user:${page}` }, how))
})

send({ type: "ready", state: text(note.diff()) })
