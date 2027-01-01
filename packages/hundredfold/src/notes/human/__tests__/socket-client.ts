/**
 * A page at the other end of a note's live connection, for the tests: every byte it is sent is kept, and it keeps a
 * document of its own from the sync frames, as the editor's link does.
 */
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import WebSocket from "ws"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import {
  NOTE_FRAME, noteFrame, readNoteFrame, readNotice, type NoteNotice,
} from "@hundredfold/gateway-events"

export interface Page {
  socket: WebSocket
  doc: Y.Doc
  /** The document's text as every byte sent, for a search for words that should not be there. */
  bytes: () => string
  /** In the order they came: each notice, and `sync:<type>` for each sync frame. */
  heard: (NoteNotice | { type: `sync:${number}` })[]
  notices: <T extends NoteNotice["type"]>(type: T) => Extract<NoteNotice, { type: T }>[]
  /** Resolves with the close code. */
  closed: Promise<number>
  code: () => number | undefined
  /** The gateway's step 1 has arrived. */
  asked: Promise<void>
  /** The page's step 1, and resolves once the answer is applied. */
  load: () => Promise<void>
  /** Resolves once the gateway has confirmed this many frames. */
  saved: (upTo: number) => Promise<void>
  send: (frame: Uint8Array) => void
  /** Writes to the page's own document and sends what that made, marked as one action. */
  type: (write: (doc: Y.Doc) => void) => void
  until: (what: () => boolean, ms?: number) => Promise<void>
  close: () => void
}

const sync = (type: number, body: Uint8Array): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, type)
  encoding.writeVarUint8Array(encoder, body)
  return noteFrame(NOTE_FRAME.sync, encoding.toUint8Array(encoder))
}

export const stepOne = (doc: Y.Doc): Uint8Array => sync(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(doc))
export const updateOf = (update: Uint8Array): Uint8Array => sync(syncProtocol.messageYjsUpdate, update)

export function connectPage(url: string, headers: Record<string, string>, origin: string): Page {
  const socket = new WebSocket(url, { headers, origin })
  const doc = new Y.Doc()
  const got: Uint8Array[] = []
  const heard: Page["heard"] = []
  const waiting = new Set<() => void>()
  let code: number | undefined
  let loaded = false
  const changed = (): void => { for (const look of [...waiting]) look() }

  const until: Page["until"] = (what, ms = 10_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(look)
      reject(new Error(`Not within ${ms} ms; heard ${JSON.stringify(heard)}, closed ${code}`))
    }, ms)
    const look = (): void => {
      const met = what()
      // Nothing more comes on a connection that has closed.
      if (!met && code === undefined) return
      clearTimeout(timer)
      waiting.delete(look)
      if (met) resolve()
      else reject(new Error(`Closed ${code} first; heard ${JSON.stringify(heard)}`))
    }
    waiting.add(look)
    look()
  })

  socket.on("message", (data) => {
    const bytes = new Uint8Array(data as Buffer)
    got.push(bytes)
    const frame = readNoteFrame(bytes)!
    if (frame.kind === NOTE_FRAME.notice) {
      heard.push(readNotice(frame.payload))
    } else {
      const decoder = decoding.createDecoder(frame.payload)
      const type = decoding.readVarUint(decoder)
      const body = decoding.readVarUint8Array(decoder)
      heard.push({ type: `sync:${type}` })
      if (type !== syncProtocol.messageYjsSyncStep1) Y.applyUpdate(doc, body, socket)
      if (type === syncProtocol.messageYjsSyncStep2) loaded = true
    }
    changed()
  })
  const closed = new Promise<number>((resolve) => {
    socket.on("close", (given) => {
      code = given
      changed()
      resolve(given)
    })
    // A refused upgrade.
    socket.on("error", () => {})
  })

  const notices: Page["notices"] = (type) => heard.filter((one): one is never => one.type === type)
  const send = (frame: Uint8Array): void => socket.send(frame)
  return {
    socket, doc, heard, notices, closed, until, send,
    bytes: () => got.map((one) => Buffer.from(one).toString("utf8")).join("\n"),
    code: () => code,
    get asked() {
      return until(() => heard.some((one) => one.type === "sync:0"))
    },
    async load() {
      await this.asked
      send(stepOne(doc))
      await until(() => loaded)
    },
    saved: (upTo) => until(() => notices("saved").some((one) => one.upTo >= upTo)),
    type(write) {
      const made: Uint8Array[] = []
      const keep = (update: Uint8Array): void => void made.push(update)
      doc.on("update", keep)
      doc.transact(() => write(doc))
      doc.off("update", keep)
      send(noteFrame(NOTE_FRAME.update, Y.mergeUpdates(made)))
    },
    close: () => socket.close(),
  }
}
