// One note held open: its document, its live connection, and the words that are in neither. It lives in the page's
// memory for as long as anything typed in it is not saved, whether or not a screen is showing it, so that going to
// another note loses nothing (FR-032).
import * as Y from "yjs"
import type { NoteUnplaced } from "@hundredfold/gateway-events"
import { gatewayTransport } from "@/lib/gateway-transport"
import { linkNote, type LinkEnd, type LinkOptions, type LinkSocket, type LinkState, type NoteLink } from "@/lib/notes-live/link"
import { dismissUnplaced } from "./api"
import { noteFiles, type NoteFiles } from "./files"

/** Words the person typed that are not in the note, offered until they put them away. */
export interface Offer {
  key: string
  words: string
  /** Set for one the gateway holds, which has to be told: each part it handed over, and where it was typed. */
  held?: { items: string[]; block: string | null }
}

export interface SessionView {
  /** A new one each time the note is loaded afresh. */
  doc: Y.Doc
  link: LinkState
  offers: readonly Offer[]
  /** Why the note was last loaded afresh. */
  reloaded?: LinkEnd
  fileProblem?: string
}

/** The note is loaded afresh after these: the document here cannot be written from again. */
export const AFRESH = new Set<LinkEnd>(["refused", "large", "read-only", "replaced"])
/** After these the reader may not have the note, so nothing of it is held. */
const FORGET = new Set<LinkEnd>(["denied", "deleted", "signed-out"])

export interface SessionWorld {
  openSocket?(url: string): LinkSocket
  url(noteId: string): string
  dismiss(noteId: string, item: string): Promise<unknown>
}

const app: SessionWorld = {
  openSocket: (url) => {
    const at = new URL(url)
    return gatewayTransport().openSocket(at.pathname + at.search) as unknown as LinkSocket
  },
  url: (noteId) => gatewayTransport().socketUrl(`/ws/human-notes/${encodeURIComponent(noteId)}`),
  dismiss: dismissUnplaced,
}

export class NoteSession {
  readonly files: NoteFiles
  private view!: SessionView
  private link!: NoteLink
  private readonly listeners = new Set<() => void>()
  /** Writes what a screen's editor is still composing. */
  private readonly flushers = new Set<() => void>()
  private offered = 0
  private closed = false

  constructor(readonly noteId: string, private readonly world: SessionWorld = app) {
    this.files = noteFiles(noteId, (failed) => this.show({ fileProblem: failed }))
    this.start({ offers: [] })
  }

  get snapshot(): SessionView {
    return this.view
  }

  /** Something here would be lost with the page. */
  get unsaved(): boolean {
    return this.view.link.unsaved || this.view.offers.length > 0 || this.files.waiting > 0
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** What `markInput` marks actions on, whichever connection is the present one. */
  readonly actions = { act: () => this.link.act(), settle: () => this.link.settle() }

  private start(keep: Pick<SessionView, "offers" | "reloaded">): void {
    const doc = new Y.Doc()
    let link: NoteLink | undefined
    const options: LinkOptions = {
      doc,
      url: this.world.url(this.noteId),
      openSocket: this.world.openSocket,
      onState: (state) => { if (!link || this.link === link) this.stateIs(state) },
      onAdrift: (words) => this.add(words.map((one) => ({ words: one }))),
      onUnplaced: (items) => this.addFromGateway(items),
    }
    this.view = { doc, link: { status: "connecting", synced: false, edit: undefined, unsaved: false, people: [] }, ...keep }
    this.link = link = linkNote(options)
    this.tell()
  }

  private stateIs(state: LinkState): void {
    this.show({ link: state })
    const end = state.end
    if (!end) return
    // The link hands back its last words once it has said it is over.
    queueMicrotask(() => {
      if (this.closed) return
      if (AFRESH.has(end)) this.start({ offers: this.view.offers, reloaded: end })
      else if (FORGET.has(end)) this.show({ doc: new Y.Doc() })
    })
  }

  private show(change: Partial<SessionView>): void {
    this.view = { ...this.view, ...change }
    this.tell()
  }

  private tell(): void {
    for (const listener of this.listeners) listener()
  }

  private add(words: Omit<Offer, "key">[]): void {
    const offers = words.filter((one) => one.words.trim()).map((one) => ({ ...one, key: `offer-${++this.offered}` }))
    if (offers.length) this.show({ offers: [...this.view.offers, ...offers] })
  }

  /** A word typed key by key comes back a letter at a time, so what was typed in one block is offered as one. */
  private addFromGateway(items: NoteUnplaced[]): void {
    const offers = [...this.view.offers]
    const known = new Set(offers.flatMap((offer) => offer.held?.items ?? []))
    for (const { id, block, text } of items.filter((item) => !known.has(item.id))) {
      const last = offers.at(-1)
      if (last?.held && last.held.block === block) {
        offers[offers.length - 1] = { ...last, words: last.words + text, held: { block, items: [...last.held.items, id] } }
      } else offers.push({ key: `offer-${++this.offered}`, words: text, held: { block, items: [id] } })
    }
    this.show({ offers })
  }

  /** Words the editor could put nowhere. */
  readonly unplaced = (words: string): void => this.add([{ words }])

  dismiss(key: string): void {
    const offer = this.view.offers.find((one) => one.key === key)
    // If the gateway cannot be told it offers the words again, which loses nothing.
    for (const item of offer?.held?.items ?? []) void this.world.dismiss(this.noteId, item).catch(() => {})
    this.show({ offers: this.view.offers.filter((one) => one !== offer) })
  }

  /** The words of the last changes that are not known to be saved, beside what is offered already. */
  unconfirmed(): string[] {
    this.finish()
    return this.link.unconfirmed()
  }

  onFinish(flush: () => void): () => void {
    this.flushers.add(flush)
    return () => void this.flushers.delete(flush)
  }

  finish(): void {
    for (const flush of this.flushers) flush()
  }

  /** Connects anew, for a note that was closed on and can be opened again. */
  again(): void {
    this.link.close()
    this.start({ offers: this.view.offers })
  }

  wake(): void {
    this.link.wake()
    this.files.retry()
  }

  close(): void {
    this.closed = true
    this.link.close()
  }
}
