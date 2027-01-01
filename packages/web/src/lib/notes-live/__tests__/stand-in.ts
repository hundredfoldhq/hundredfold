/**
 * A gateway to hold the link to. It keeps a document, counts and confirms as `human-note-frames.ts` says, and can be
 * told to drop, delay and refuse. Nothing moves until `step` or `run` is called, so a test picks what arrives when.
 */
import {
  NOTE_CLOSE, NOTE_FRAME, NOTE_PROTOCOL_VERSION, noteFrame, noticeFrame, readNoteFrame, type NoteNotice, type NoteUnplaced,
} from '@hundredfold/gateway-events'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import type { LinkSocket } from '../link'

type Frame = Uint8Array<ArrayBuffer>

export interface Taken {
  marked: boolean
  update: Uint8Array
}

class Connection implements LinkSocket {
  binaryType = ''
  onmessage: LinkSocket['onmessage'] = null
  onclose: LinkSocket['onclose'] = null
  readonly toGateway: Frame[] = []
  readonly toPage: (Frame | { close: number })[] = []
  counted = 0
  confirmed = 0
  gone = false
  /** The gateway has closed it, and takes nothing more, though the page may not have heard yet. */
  shut = false

  constructor(readonly url: string) {}

  send(frame: Frame): void {
    if (!this.gone && !this.shut) this.toGateway.push(frame)
  }

  close(): void {
    this.gone = true
  }
}

export class StandIn {
  readonly doc = new Y.Doc()
  /** Every update a page sent, in the order it was taken. */
  readonly taken: Taken[] = []
  readonly connections: Connection[] = []
  document = 7
  version = NOTE_PROTOCOL_VERSION
  edit = true
  /** Every word that has been in the note as committed. One that somebody else removes later is in its history. */
  readonly everSaved = new Set<string>()
  /** Words sent into a block that was gone, which wait until the person puts them away. */
  readonly unplaced: NoteUnplaced[] = []
  /** Words sent that are not yet part of the document, as they wait for something it lacks. */
  private waiting: Y.Item[] = []
  /** False, and `saved` waits for `commit`. */
  commits = true
  /** The next update is not taken: the page is told why and closed. */
  refuses: NoteNotice | undefined | false = false

  readonly open = (url: string): LinkSocket => {
    const connection = new Connection(url)
    this.connections.push(connection)
    this.notice({ type: 'hello', version: this.version, document: this.document, you: 'user:1', edit: this.edit }, connection)
    if (this.unplaced.length) this.notice({ type: 'unplaced', items: [...this.unplaced] }, connection)
    this.frame(connection, (to) => syncProtocol.writeSyncStep1(to, this.doc))
    return connection
  }

  get connection(): Connection {
    return this.connections.at(-1)!
  }

  private frame(connection: Connection, write: (to: encoding.Encoder) => void): void {
    const encoder = encoding.createEncoder()
    write(encoder)
    connection.toPage.push(noteFrame(NOTE_FRAME.sync, encoding.toUint8Array(encoder)))
  }

  notice(notice: NoteNotice, to = this.connection): void {
    to.toPage.push(noticeFrame(notice))
  }

  /** A change by somebody else, told to the page that is connected. */
  change(write: (doc: Y.Doc) => void): void {
    // What was accepted is written within a quarter of a second, and before anything code writes.
    for (const word of words(this.doc)) this.everSaved.add(word)
    let update: Uint8Array | undefined
    const keep = (made: Uint8Array): void => void (update = made)
    this.doc.on('update', keep)
    this.doc.transact(() => write(this.doc))
    this.doc.off('update', keep)
    for (const word of words(this.doc)) this.everSaved.add(word)
    const connection = this.connections.at(-1)
    if (connection && !connection.gone && update) this.frame(connection, (to) => syncProtocol.writeUpdate(to, update!))
  }

  /** Commits what was taken and says so. */
  commit(connection = this.connection): void {
    for (const word of words(this.doc)) this.everSaved.add(word)
    if (connection.counted === connection.confirmed) return
    connection.confirmed = connection.counted
    this.notice({ type: 'saved', upTo: connection.counted }, connection)
  }

  /** Closes as the gateway does: what it accepted is committed and said first. */
  end(code: number, notice?: NoteNotice): void {
    const connection = this.connection
    this.commit(connection)
    if (notice) this.notice(notice, connection)
    connection.toPage.push({ close: code })
    connection.toGateway.length = 0
    connection.shut = true
  }

  private refuse(): void {
    const notice = this.refuses || undefined
    this.refuses = false
    this.end(NOTE_CLOSE.refused, notice)
  }

  /** The network goes: what is on its way either way is lost. */
  drop(): void {
    const connection = this.connection
    if (connection.gone) return
    connection.gone = true
    connection.onclose?.({ code: 1006 })
  }

  private receive(connection: Connection, data: Frame): void {
    const { kind, payload } = readNoteFrame(data)!
    if (kind === NOTE_FRAME.update) return this.take(connection, payload, true)
    const decoder = decoding.createDecoder(payload)
    const type = decoding.readVarUint(decoder)
    const body = decoding.readVarUint8Array(decoder)
    if (type === syncProtocol.messageYjsSyncStep1) return this.frame(connection, (to) => syncProtocol.writeSyncStep2(to, this.doc, body))
    this.take(connection, body, false)
  }

  private take(connection: Connection, update: Uint8Array, marked: boolean): void {
    if (this.refuses !== false) return this.refuse()
    this.taken.push({ marked, update })
    const had = Y.decodeStateVector(Y.encodeStateVector(this.doc))
    Y.applyUpdate(this.doc, update)
    // Told ahead of the `saved` that covers the update, as the gateway tells it.
    this.strand(connection, update, had)
    connection.counted++
    // What waits holds back every number after it.
    if (this.commits && !this.doc.store.pendingStructs && !this.doc.store.pendingDs) this.commit(connection)
  }

  /** What the update, or one that waited for it, put into a block that somebody had removed. */
  private strand(connection: Connection, update: Uint8Array, had: Map<number, number>): void {
    const { structs, ds } = Y.decodeUpdate(update)
    for (const struct of structs) {
      if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentString)) continue
      if (struct.id.clock >= (had.get(struct.id.client) ?? 0) && !Y.isDeleted(ds, struct.id)) this.waiting.push(struct)
    }
    const items: NoteUnplaced[] = []
    this.waiting = this.waiting.filter(({ id: { client, clock }, content }) => {
      if (clock >= Y.getState(this.doc.store, client)) return true
      const id = `${client}:${clock}`
      const told = this.unplaced.some((item) => item.id === id)
      if (!told && Y.getItem(this.doc.store, Y.createID(client, clock)).deleted) items.push({ id, block: null, text: (content as Y.ContentString).str })
      return false
    })
    if (!items.length) return
    this.unplaced.push(...items)
    this.notice({ type: 'unplaced', items }, connection)
  }

  /** Delivers one frame. `toPage` picks the direction where both have one. False if nothing was on its way. */
  step(toPage = true): boolean {
    const connection = this.connections.at(-1)
    if (!connection || connection.gone) return false
    const down = connection.toPage.length && (toPage || !connection.toGateway.length)
    if (down) this.deliver(connection, connection.toPage.shift()!)
    else if (connection.toGateway.length) this.receive(connection, connection.toGateway.shift()!)
    else return false
    return true
  }

  private deliver(connection: Connection, next: Frame | { close: number }): void {
    if ('close' in next) {
      connection.gone = true
      connection.onclose?.({ code: next.close })
    } else {
      connection.onmessage?.({ data: next.slice().buffer })
    }
  }

  run(): void {
    while (this.step());
  }
}

/* ── A note of paragraphs, enough like the editor's for the link ──────────── */

type Blocks = Y.Map<Y.Map<unknown>>

export const blocks = (doc: Y.Doc): Blocks => doc.getMap('blocks')
export const textIn = (doc: Y.Doc, id: string): Y.Text => blocks(doc).get(id)!.get('text') as Y.Text

export function paragraph(doc: Y.Doc, id: string, words = ''): void {
  const block = new Y.Map<unknown>()
  blocks(doc).set(id, block)
  block.set('text', new Y.Text(words))
}

/** As the editor does it: the rest of the text goes to a new paragraph. */
export function split(doc: Y.Doc, id: string, at: number, made: string): void {
  doc.transact(() => {
    const text = textIn(doc, id)
    const rest = text.toString().slice(at)
    paragraph(doc, made, rest)
    text.delete(at, rest.length)
  })
}

export function join(doc: Y.Doc, first: string, second: string): void {
  doc.transact(() => {
    const words = textIn(doc, second).toString()
    textIn(doc, first).insert(textIn(doc, first).length, words)
    blocks(doc).delete(second)
  })
}

export const allText = (doc: Y.Doc): string =>
  [...blocks(doc).values()].map((block) => String(block.get('text'))).join('\n')

/** A marked word, or a single key of the random rounds. */
const words = (doc: Y.Doc): string[] => allText(doc).match(/«[^»]*»|[\u4e00-\u9fff]/g) ?? []
