/**
 * The process the kill test stops: one note's live document on a real database, spoken to by its parent in place of
 * the live connection. Bundled and run by `live-kill.test.ts`.
 */
import Database from "better-sqlite3"
import { createLiveNotes, type Applied, type Listener } from "../live.js"

const [file, noteId] = process.argv.slice(2)
const db = new Database(file)
db.pragma("busy_timeout = 10000")
const note = createLiveNotes(db).open(noteId)

const send = (message: object): void => void process.send!(message)
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")

/** One for each page. */
const connections: Listener[] = [{}, {}]

note.listen({
  changed: (update, from) => send({ type: "changed", update: text(update), from: from && connections.indexOf(from) }),
  saved: (seq) => send({ type: "saved", seq }),
})

process.on("message", ({ page, number, update }: { page: number; number: number; update: string }) => {
  const answer = (result: Applied): void => send({ type: "applied", page, number, result })
  answer(note.apply(Buffer.from(update, "base64"), { person: `user:${page}` }, { from: connections[page], applied: answer }))
})

send({ type: "ready", state: text(note.diff()) })
