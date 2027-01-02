// One note held open: its document, its live connection, and the words that are in neither. It lives in the page's
// memory for as long as anything typed in it is not saved, whether or not a screen is showing it, so that going to
// another note loses nothing (FR-032).
import * as Y from "yjs"
import type { NoteUnplaced } from "@hundredfold/gateway-events"
import { gatewayTransport } from "@/lib/gateway-transport"
import { linkNote, type LinkEnd, type LinkOptions, type LinkSocket, type LinkState, type NoteLink } from "@/lib/notes-live/link"
import { dismissUnplaced } from "./api"
import { noteFiles, type NoteFiles } from "./files"
import { shownOffers } from "./offers"

/** Words the person typed that are not in the note, offered until they put them away. */
export interface Offer {
  key: string
  words: string
  /** Set for one the gateway holds, which has to be told: each part it handed over, and where it was typed. */
  held?: { items: { id: string; text: string }[]; block: string | null; /** Handed over a letter at a time. */ letters: boolean }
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
/** How long before a note that could not be opened is tried again, doubling up to the second. */
const RETRY_MS = 5000
const RETRY_MOST_MS = 60_000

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

/** By the first part the gateway handed over, so that an offer made anew of it is not taken for another on the screen. */
const keysOf = (offers: readonly Offer[]): Map<string, string> =>
  new Map(offers.flatMap((offer) => offer.held ? [[offer.held.items[0]!.id, offer.key] as const] : []))

export class NoteSession {
  readonly files: NoteFiles
  private view!: SessionView
  private link!: NoteLink
  private readonly listeners = new Set<() => void>()
  /** Writes what a screen's editor is still composing. */
  private readonly flushers = new Set<() => void>()
  private offered = 0
  private retryIn = RETRY_MS
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  /** No screen shows the note, so nothing is tried again until one does. */
  private resting = false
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
    return this.view.link.unsaved || shownOffers(this.view.offers).length > 0 || this.files.waiting > 0
  }

  /** Words typed here that are not in the note: still on their way, or offered back. */
  get wordsHeld(): boolean {
    return this.view.link.unsaved || shownOffers(this.view.offers).length > 0
  }

  /** Over for this document, and worth another try when somebody looks at the note again. */
  get ended(): boolean {
    const { end } = this.view.link
    return !!end && end !== "new-app"
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** What `markInput` marks actions on, whichever connection is the present one. */
  readonly actions = { act: () => this.link.act(), settle: () => this.link.settle() }

  /**
   * `behind` tries the note again with what is on screen left as it is, until the new connection has the note or has
   * something else to say.
   */
  private start(keep: Pick<SessionView, "offers" | "reloaded">, behind = false): void {
    const doc = new Y.Doc()
    let link: NoteLink | undefined
    let shown = !behind
    const options: LinkOptions = {
      doc,
      url: this.world.url(this.noteId),
      openSocket: this.world.openSocket,
      onState: (state) => {
        if (link && this.link !== link) return
        if (!shown && state.end === "closed") return this.retryLater()
        if (!shown && !state.synced && !state.end) return
        if (!shown) this.view = { ...this.view, doc, reloaded: undefined }
        shown = true
        this.stateIs(state)
      },
      onAdrift: (words) => this.add(words.map((one) => ({ words: one }))),
      onUnplaced: (items, whole) => this.addFromGateway(items, whole),
      onPlaced: (items) => this.takePlaced(items),
      onEnding: () => this.finish(),
    }
    if (shown) this.view = { doc, link: { status: "connecting", synced: false, edit: undefined, unsaved: false, people: [] }, ...keep }
    this.link = link = linkNote(options)
    this.tell()
  }

  private stateIs(state: LinkState): void {
    const back = state.status === "live" && this.view.link.status !== "live"
    this.show({ link: state })
    if (back) this.files.retry()
    if (state.synced && !state.end) this.retryIn = RETRY_MS
    const end = state.end
    if (!end) return
    if (end === "closed") this.retryLater()
    // The link hands back its last words once it has said it is over.
    queueMicrotask(() => {
      if (this.closed) return
      if (AFRESH.has(end)) this.start({ offers: this.view.offers, reloaded: end })
      else if (FORGET.has(end)) this.show({ doc: new Y.Doc() })
    })
  }

  private retryLater(): void {
    if (this.resting) return
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.retry(), this.retryIn)
    this.retryIn = Math.min(this.retryIn * 2, RETRY_MOST_MS)
  }

  private retry(): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.link.close()
    this.start(this.view, true)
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

  /**
   * A word typed key by key comes back a letter at a time, so letters typed in one block are offered as one. A `whole`
   * list takes the place of what the gateway handed over before; the page's own offers stay.
   */
  private addFromGateway(items: NoteUnplaced[], whole?: true): void {
    const before = this.view.offers
    const offers = whole ? before.filter((offer) => !offer.held) : [...before]
    const known = new Set(offers.flatMap((offer) => offer.held?.items.map((item) => item.id) ?? []))
    const keys = keysOf(before)
    for (const item of items.filter((one) => !known.has(one.id))) this.handOver(offers, item, keys.get(item.id))
    if (offers.length || before.length) this.show({ offers })
  }

  private handOver(offers: Offer[], { id, block, text }: NoteUnplaced, key?: string): void {
    const letters = [...text].length === 1
    const last = offers.at(-1)
    if (letters && last?.held?.letters && last.held.block === block) {
      offers[offers.length - 1] = { ...last, words: last.words + text, held: { block, letters, items: [...last.held.items, { id, text }] } }
    } else offers.push({ key: key ?? `offer-${++this.offered}`, words: text, held: { block, letters, items: [{ id, text }] } })
  }

  /** Words handed back that are in the note after all: what is left of each is offered, and nothing where none is. */
  private takePlaced(items: { id: string; text: string }[]): void {
    const left = new Map(items.map(({ id, text }) => [id, text]))
    const offers = this.view.offers.flatMap((offer) => {
      if (!offer.held?.items.some((item) => left.has(item.id))) return [offer]
      const kept = offer.held.items.map((item) => ({ ...item, text: left.get(item.id) ?? item.text })).filter((item) => item.text)
      const words = kept.map((item) => item.text).join("")
      return words.trim() ? [{ ...offer, words, held: { ...offer.held, items: kept } }] : []
    })
    this.show({ offers })
  }

  /** Words the editor could put nowhere. */
  readonly unplaced = (words: string): void => this.add([{ words }])

  dismiss(key: string): void {
    const offer = this.view.offers.find((one) => one.key === key)
    // If the gateway cannot be told it offers the words again, which loses nothing.
    for (const { id } of offer?.held?.items ?? []) void this.world.dismiss(this.noteId, id).catch(() => {})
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

  rest(): void {
    this.resting = true
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
  }

  /** A screen shows the note again. One that had ended, kept for its words alone, may open by now. */
  look(): void {
    this.resting = false
    if (this.ended) this.again()
  }

  /** Connects anew, for a note that was closed on and can be opened again. The offers stay. */
  again(): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.link.close()
    this.start({ offers: this.view.offers })
  }

  wake(): void {
    if (this.retryTimer) this.retry()
    else this.link.wake()
    this.files.retry()
  }

  close(): void {
    this.closed = true
    clearTimeout(this.retryTimer)
    this.files.stop()
    this.link.close()
  }
}
