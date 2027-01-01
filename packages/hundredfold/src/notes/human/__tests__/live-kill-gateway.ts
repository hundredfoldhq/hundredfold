/**
 * The process the kill test stops: one note's live document on a real database, spoken to by its parent in place of
 * the live connection. Bundled and run by `live-kill.test.ts`.
 */
import Database from "better-sqlite3"
import { forkHelper } from "../helper-host.js"
import { createLiveNotes, type Applied, type Listener } from "../live.js"

const [file, noteId, helper] = process.argv.slice(2)
const db = new Database(file)
db.pragma("busy_timeout = 10000")
const note = createLiveNotes(db, { helper: forkHelper(helper) }).open(noteId)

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
  void note.apply(Buffer.from(update, "base64"), { person: `user:${page}` }, how).then(answer)
})

void note.diff({ person: "user:0" }, () => true).then((state) => {
  if ("refused" in state) throw new Error(`Refused: ${state.refused}`)
  send({ type: "ready", state: text(state.update) })
})
