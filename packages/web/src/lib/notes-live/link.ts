/**
 * The page's half of a note's live connection (`@hundredfold/gateway-events`, human-note-frames). It keeps the document in
 * step, sends what one input event did as one marked update, keeps every update until the gateway says it is saved, and
 * does what each close code asks. Everything it holds is in memory: nothing of a note goes to the browser's storage.
 */
import {
  NOTE_CLOSE, NOTE_FRAME, NOTE_PROTOCOL_VERSION, NOTE_QUERY, NOTE_SILENCE_MS, NOTE_SPENT_WAIT_MS, noteFrame,
  readNoteFrame, readNotice, type NoteNotice, type NotePresence, type NoteUnplaced,
} from '@hundredfold/gateway-events'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { Outbox, type Kept } from './outbox'
import { Words } from './words'

/** What of a `WebSocket` is used, so that a test can stand in for one. */
export interface LinkSocket {
  binaryType: string
  onmessage: ((event: { data: ArrayBuffer }) => void) | null
  onclose: ((event: { code: number }) => void) | null
  send(frame: Uint8Array<ArrayBuffer>): void
  close(): void
}

/** Why the link is over for this document. The page says which, and what it does next. */
export type LinkEnd =
  | 'refused' | 'large' | 'read-only' | 'signed-out' | 'denied' | 'deleted' | 'new-app' | 'replaced' | 'closed' | 'worn'

export interface LinkState {
  /** `waiting`: turned away for a minute. */
  status: 'connecting' | 'live' | 'offline' | 'waiting' | 'ended'
  /** The document has what the gateway had when it was last connected, so there is something to edit. */
  synced: boolean
  /** Whether this person may edit. Undefined until the gateway has said. */
  edit: boolean | undefined
  /** Something typed here is not yet known to be saved. */
  unsaved: boolean
  end?: LinkEnd
  people: NotePresence[]
  you?: string
}

export interface LinkOptions {
  /** The note. Only this link and the editor write to it. */
  doc: Y.Doc
  /** The socket's address, without a query. */
  url: string
  openSocket?(url: string): LinkSocket
  onState(state: LinkState): void
  /**
   * Words the person typed that are not in the note and will not get there by themselves, to be offered to them. Each is
   * given once.
   */
  onAdrift(words: string[]): void
  /**
   * The link is about to gather its words, or stop taking them: whoever writes to the document writes now what they are
   * still composing.
   */
  onEnding?(): void
  /**
   * The same, as the gateway hands them back. `whole`: these are all it holds for the person, said on connecting, and
   * what it handed over before and is not among them is offered no more.
   */
  onUnplaced?(items: NoteUnplaced[], whole?: true): void
  /** Words it handed back that are in the note after all: what is left of each, and "" for none. */
  onPlaced?(items: { id: string; text: string }[]): void
}

export interface NoteLink {
  readonly state: LinkState
  /**
   * Starts one action: what is written to the document until `settle` goes as one marked update. `written` is told of
   * the first write, for an action whose writing comes later.
   */
  act(written?: () => void): void
  settle(): void
  /** Every word not yet known to be saved, for a page that is about to be left. */
  unconfirmed(): string[]
  /** The network came back, or the page was looked at again: connect now. */
  wake(): void
  close(): void
}

const FIRST_RETRY_MS = 500
const MAX_RETRY_MS = 15_000
const MAX_SILENT_WAIT_MS = 5 * 60_000

const ENDS: Readonly<Record<number, LinkEnd>> = {
  // Sent again it would be closed again.
  [NOTE_CLOSE.tooBig]: 'large',
  [NOTE_CLOSE.refused]: 'refused',
  [NOTE_CLOSE.signedOut]: 'signed-out',
  [NOTE_CLOSE.denied]: 'denied',
  [NOTE_CLOSE.deleted]: 'deleted',
  [NOTE_CLOSE.newer]: 'replaced',
  [NOTE_CLOSE.closed]: 'closed',
  [NOTE_CLOSE.worn]: 'worn',
}

type Timer = ReturnType<typeof setTimeout> | undefined

class Link implements NoteLink {
  state: LinkState = { status: 'connecting', synced: false, edit: undefined, unsaved: false, people: [] }
  private readonly outbox = new Outbox()
  private readonly words = new Words()
  private socket: LinkSocket | undefined
  /** The gateway's step 1 has arrived on this connection, so updates may go. */
  private ready = false
  /** The updates of the action being made, if one is. */
  private action: Uint8Array[] | undefined
  private written: (() => void) | undefined
  /** The gateway's step 1 has been read on this connection. */
  private greeted = false
  /** What the gateway holds for the person, gathered until its step 1 says the list is over. */
  private holds: NoteUnplaced[] | undefined
  private heardAt = 0
  private document: number | undefined
  private why: LinkEnd | undefined
  private failures = 0
  private openedAt = 0
  private silences = 0
  private retryTimer: Timer
  private silenceTimer: Timer

  constructor(private readonly options: LinkOptions) {
    options.doc.on('afterTransaction', this.seen)
    options.doc.on('update', this.updated)
    this.connect()
  }

  /* ── What is written here ───────────────────────────────────────────────── */

  private readonly seen = (tr: Y.Transaction): void => {
    if (tr.origin !== this && this.state.edit !== false) this.words.local(tr)
  }

  private readonly updated = (update: Uint8Array, origin: unknown): void => {
    if (origin === this || this.state.edit === false) return
    if (this.action) {
      this.action.push(update)
      this.written?.()
      this.written = undefined
    } else this.keep(update, false)
    this.report()
  }

  act(written?: () => void): void {
    this.settle()
    this.action = []
    this.written = written
  }

  settle(): void {
    const updates = this.action
    this.action = undefined
    this.written = undefined
    if (updates?.length) this.keep(updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates), true)
  }

  private keep(bytes: Uint8Array, marked: boolean): void {
    this.words.settle(this.outbox.next)
    const kept = this.outbox.add(bytes, marked)
    if (this.ready) this.send(kept)
  }

  unconfirmed(): string[] {
    this.settle()
    return this.words.unconfirmed()
  }

  /* ── The connection ─────────────────────────────────────────────────────── */

  private connect(): void {
    clearTimeout(this.retryTimer)
    const query = new URLSearchParams({ [NOTE_QUERY.version]: String(NOTE_PROTOCOL_VERSION) })
    if (this.document !== undefined) query.set(NOTE_QUERY.document, String(this.document))
    const open = this.options.openSocket ?? ((url: string) => new WebSocket(url) as unknown as LinkSocket)
    const socket = open(`${this.options.url}?${query}`)
    socket.binaryType = 'arraybuffer'
    socket.onmessage = ({ data }) => this.socket === socket && this.received(new Uint8Array(data))
    socket.onclose = ({ code }) => this.socket === socket && this.closed(code)
    this.socket = socket
    this.ready = false
    this.greeted = false
    this.holds = undefined
    this.heardAt = this.openedAt = Date.now()
    this.outbox.reconnected()
    this.words.gateway.has()
    this.watchSilence()
    this.update({ status: 'connecting' })
  }

  /** Lets go of the socket, so that nothing more is heard of it. */
  private drop(): void {
    const socket = this.socket
    this.socket = undefined
    this.ready = false
    // The connection ended before the list was over: what came of it is shown, and replaces nothing.
    const held = this.holds
    this.holds = undefined
    if (held?.length) this.options.onUnplaced?.(held)
    clearTimeout(this.silenceTimer)
    this.silenceTimer = undefined
    socket?.close()
  }

  private closed(code: number): void {
    this.drop()
    const end = ENDS[code]
    if (end) return this.end(this.why ?? end)
    this.why = undefined
    // Only a connection that lasted starts the waits over: a gateway that takes one and closes it is not asked faster.
    if (Date.now() - this.openedAt > NOTE_SILENCE_MS) this.failures = 0
    if (code === NOTE_CLOSE.spent) return this.retry(NOTE_SPENT_WAIT_MS, 'waiting')
    this.retry(Math.min(FIRST_RETRY_MS * 2 ** this.failures++, MAX_RETRY_MS), 'offline')
  }

  private retry(after: number, status: 'offline' | 'waiting'): void {
    this.retryTimer = setTimeout(() => this.connect(), after)
    this.update({ status, people: [] })
  }

  wake(): void {
    const { status } = this.state
    // A socket can be dead and not know it, as after a sleep, with nothing waiting to find that out.
    const quiet = status === 'live' && Date.now() - this.heardAt > NOTE_SILENCE_MS
    if (quiet) this.drop()
    if (quiet || status === 'offline') this.connect()
  }

  /** Nothing confirmed for too long. The first time it connects again at once, then waits longer each time. */
  private silent(): void {
    this.drop()
    const wait = this.silences ? Math.min(NOTE_SILENCE_MS * 2 ** (this.silences - 1), MAX_SILENT_WAIT_MS) : FIRST_RETRY_MS
    this.silences++
    this.retry(wait, 'offline')
  }

  /** Waits for the gateway's step 1, and then for what is sent to be confirmed. */
  private watchSilence(): void {
    if ((this.greeted && !this.outbox.size) || !this.socket) {
      clearTimeout(this.silenceTimer)
      this.silenceTimer = undefined
      return
    }
    this.silenceTimer ??= setTimeout(() => this.silent(), NOTE_SILENCE_MS)
  }

  /* ── Frames ─────────────────────────────────────────────────────────────── */

  private send(kept: Kept): void {
    const frame = kept.marked ? noteFrame(NOTE_FRAME.update, kept.bytes) : this.syncFrame((to) => syncProtocol.writeUpdate(to, kept.bytes))
    this.outbox.counted(kept)
    this.socket!.send(frame)
    this.watchSilence()
  }

  private syncFrame(write: (to: encoding.Encoder) => void): Uint8Array<ArrayBuffer> {
    const encoder = encoding.createEncoder()
    write(encoder)
    return noteFrame(NOTE_FRAME.sync, encoding.toUint8Array(encoder))
  }

  private received(data: Uint8Array): void {
    this.heardAt = Date.now()
    const frame = readNoteFrame(data)
    if (frame?.kind === NOTE_FRAME.sync) this.sync(decoding.createDecoder(frame.payload))
    else if (frame?.kind === NOTE_FRAME.notice) this.notice(readNotice(frame.payload))
  }

  private sync(decoder: decoding.Decoder): void {
    const type = decoding.readVarUint(decoder)
    if (type === syncProtocol.messageYjsSyncStep1) return this.gatewayHas(decoding.readVarUint8Array(decoder))
    const update = decoding.readVarUint8Array(decoder)
    this.words.gateway.sent(update)
    Y.applyUpdate(this.options.doc, update, this)
    if (type === syncProtocol.messageYjsSyncStep2) this.update({ status: 'live', synced: true })
  }

  /** The gateway's step 1: what is kept goes first, each as it was, then what else the gateway lacks. */
  private gatewayHas(stateVector: Uint8Array): void {
    if (this.holds) this.options.onUnplaced?.(this.holds, true)
    this.holds = undefined
    this.greeted = true
    clearTimeout(this.silenceTimer)
    this.silenceTimer = undefined
    this.words.gateway.has(stateVector)
    this.settle()
    // What was typed and not saved cannot be sent any more, and the document holds it.
    if (this.state.edit === false && this.outbox.size) return this.end('read-only')
    if (!this.outbox.size) this.silences = 0
    if (this.state.edit !== false) this.sendAll(stateVector)
    this.watchSilence()
  }

  private sendAll(stateVector: Uint8Array): void {
    for (const kept of this.outbox.all()) this.send(kept)
    this.ready = true
    const rest = Y.encodeStateAsUpdate(this.options.doc, stateVector)
    this.outbox.counted(undefined, rest)
    this.socket!.send(this.syncFrame((to) => syncProtocol.writeSyncStep2(to, this.options.doc, stateVector)))
  }

  /** A type this page does not know is passed over. */
  private notice(notice: NoteNotice): void {
    if (notice.type === 'hello') this.hello(notice)
    else if (notice.type === 'saved') this.saved(notice.upTo)
    else if (notice.type === 'access') this.access(notice.edit)
    else if (notice.type === 'here') this.update({ people: notice.people })
    else if (notice.type === 'unplaced') this.unplaced(notice.items)
    else if (notice.type === 'placed') this.placed(notice.items)
    else if (notice.type === 'refused') this.why = notice.why
  }

  private unplaced(items: NoteUnplaced[]): void {
    if (this.holds) this.holds.push(...items)
    else this.options.onUnplaced?.(items)
  }

  private placed(items: { id: string; text: string }[]): void {
    const left = new Map(items.map(({ id, text }) => [id, text]))
    this.holds = this.holds?.map((one) => ({ ...one, text: left.get(one.id) ?? one.text })).filter((one) => one.text)
    this.options.onPlaced?.(items)
  }

  private hello({ version, document, you, edit }: Extract<NoteNotice, { type: 'hello' }>): void {
    if (version !== NOTE_PROTOCOL_VERSION) return this.end('new-app')
    if (this.document !== undefined && this.document !== document) return this.end('replaced')
    this.document = document
    this.holds = []
    this.socket!.send(this.syncFrame((to) => syncProtocol.writeSyncStep1(to, this.options.doc)))
    if (!edit && this.state.edit !== false) this.finishWriting()
    this.update({ you, edit })
  }

  /** Before this page's writing stops counting, what is still being composed is written and kept. */
  private finishWriting(): void {
    this.options.onEnding?.()
    this.settle()
  }

  /** What was typed just now goes first: the gateway refuses it if it must, and says so. */
  private access(edit: boolean): void {
    const was = this.state.edit
    if (!edit) this.finishWriting()
    this.update({ edit })
    // What was written while it could only read was never sent, and what is typed next builds on it. A new connection
    // brings the gateway up to date first.
    if (edit && was === false) {
      this.drop()
      this.connect()
    }
  }

  private saved(upTo: number): void {
    const before = this.outbox.size
    const { entry, updates } = this.outbox.saved(upTo)
    const captions = this.words.confirmed(entry, updates)
    if (this.outbox.size < before) {
      this.silences = 0
      clearTimeout(this.silenceTimer)
      this.silenceTimer = undefined
      this.watchSilence()
    }
    this.report()
    if (captions.length) this.options.onAdrift(captions)
  }

  /* ── The end, and telling the page ──────────────────────────────────────── */

  private end(why: LinkEnd): void {
    this.options.onEnding?.()
    const words = this.unconfirmed()
    this.stop()
    this.update({ status: 'ended', end: why, people: [] })
    if (words.length) this.options.onAdrift(words)
  }

  private stop(): void {
    this.drop()
    clearTimeout(this.retryTimer)
    this.options.doc.off('afterTransaction', this.seen)
    this.options.doc.off('update', this.updated)
    this.outbox.clear()
    this.words.forget()
  }

  close(): void {
    // What was just typed still goes, and what is not confirmed is handed back.
    const words = this.unconfirmed()
    this.stop()
    this.state = { ...this.state, status: 'ended', unsaved: false }
    if (words.length) this.options.onAdrift(words)
  }

  private report(): void {
    this.update({})
  }

  private update(change: Partial<LinkState>): void {
    const next = { ...this.state, ...change, unsaved: this.outbox.size > 0 || !!this.action?.length }
    const keys = Object.keys(next) as (keyof LinkState)[]
    const same = keys.every((key) => next[key] === this.state[key])
    if (same) return
    this.state = next
    this.options.onState(next)
  }
}

export const linkNote = (options: LinkOptions): NoteLink => new Link(options)
