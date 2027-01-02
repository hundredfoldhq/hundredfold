/**
 * One page on a note's live connection (specs/025-notes-canvas: contracts/gateway.md, "Live connection"; the frames are
 * `human-note-frames.ts`). It takes the page's updates to the live note and says what of them is saved, and gives the
 * page what others write.
 *
 * Nothing of the note is sent before `access.ts` has been asked again, and a close the gateway makes commits what it had
 * accepted and says so first.
 */
import type { WebSocket } from "ws"
import {
  NOTE_CLOSE, NOTE_FRAME, NOTE_PROTOCOL_VERSION, NOTE_QUERY, NOTE_SILENCE_MS, noticeFrame, readNoteFrame,
  type NoteNotice, type NotePresence,
} from "../../shared/gateway-events.js"
import { logger } from "../../shared/logger.js"
import { historyFrom } from "./access.js"
import type { Applied, Author, Listener, LiveNote, LiveNotes, Placed, Refusal, Unplaced } from "./live-types.js"
import type { Load } from "./socket-load.js"
import { answerFrame, askFrame, readSync, updateFrame } from "./socket-frames.js"
import type { Presence, Present } from "./socket-presence.js"
import { Receipts, type Receipt } from "./socket-receipts.js"
import { BUSY_CLOSE, standingOf, type Judging, type Standing } from "./socket-standing.js"
import type { Who } from "./socket-who.js"

/**
 * How long a close waits for the last `saved`: as long as a page waits for one before it gives the connection up itself
 * and keeps its words, so that none is told to offer back what is still being applied. Less where access is gone, which
 * closes within 5 seconds (SC-010) and refuses what is not yet stored, and where the gateway is stopping, which leaves
 * the page its words. Either cuts short a wait already begun for another reason.
 */
const SETTLE_MS = NOTE_SILENCE_MS
const SETTLE_WHEN_BARRED_MS = 500
/** A gateway told to stop has 5 seconds for all of it, and this is within what the sockets have of that. */
const SETTLE_WHEN_STOPPING_MS = 1_500
/** How long the other end has to answer a close. */
const CLOSE_WITHIN_MS = 2_000

const BARRED: ReadonlySet<number> = new Set([NOTE_CLOSE.denied, NOTE_CLOSE.deleted, NOTE_CLOSE.signedOut])
/** "Service restart": the page keeps its document and connects again. */
export const RESTART_CLOSE = 1012

function settleTime(close: number): number {
  if (BARRED.has(close)) return SETTLE_WHEN_BARRED_MS
  return close === RESTART_CLOSE ? SETTLE_WHEN_STOPPING_MS : SETTLE_MS
}

/** Which of two reasons to close is the one to give: that the note is not theirs, then that the gateway is going. */
function weight(close: number): number {
  if (BARRED.has(close)) return 2
  return close === RESTART_CLOSE ? 1 : 0
}

interface End {
  close: number
  notice?: NoteNotice
}

/** What follows each refusal of `live.ts`. `denied` and `gone` are asked about again instead. */
const ENDS: Readonly<Partial<Record<Refusal, End>>> = {
  large: { close: NOTE_CLOSE.refused, notice: { type: "refused", why: "large" } },
  id: { close: NOTE_CLOSE.refused },
  unreadable: { close: NOTE_CLOSE.refused },
  worn: { close: NOTE_CLOSE.worn },
  spent: { close: NOTE_CLOSE.spent },
  closed: { close: NOTE_CLOSE.closed },
  busy: { close: BUSY_CLOSE },
}
const READ_ONLY: End = { close: NOTE_CLOSE.refused, notice: { type: "refused", why: "read-only" } }
/** "Going away": the note was let go with the page still on it. */
const GOING_AWAY = 1001

export interface PageGateway extends Judging {
  notes: () => LiveNotes
  presence: Presence
  nameOf: (writer: string) => string
  load: Load
  /** The page's connection is gone, and counts no longer. */
  left: (page: NotePage) => void
}

export const settleWithin = async (ms: number, settled: Promise<void>): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((resolve) => void (timer = setTimeout(resolve, ms)))
  await Promise.race([settled.catch((error: unknown) => logger.warn(`A note was not settled: ${String(error)}`)), late])
  clearTimeout(timer)
}

export class NotePage implements Present {
  who: NotePresence["who"] = { id: "", name: "", kind: "person" }
  private note?: LiveNote
  private off?: () => void
  private edit = false
  private closing?: Promise<void>
  /** Why the gateway is closing it, and what shortens the wait of that close to so long from now. */
  private end?: End
  private hurry?: (ms: number) => void
  private gone = false
  /** Of the document the page was told of at opening. */
  private document = 0
  /** Until the page has answered the gateway's sync, what it sends is what it had on connecting. */
  private returning = true
  private readonly receipts = new Receipts()

  private readonly listener: Listener = {
    changed: (update, from) => {
      if (from !== this.listener) this.give(updateFrame(update))
    },
    saved: (seq) => {
      this.receipts.savedThrough(seq)
      this.confirm()
    },
    unplaced: (items) => this.handBack(items),
    placed: (items) => this.withdrawOffers(items),
    names: () => this.asker.slots() ?? [],
    gone: () => void this.finish({ close: NOTE_CLOSE.denied }),
    stopped: (why) => void this.finish(ENDS[why]!),
    agentSaved: (agent, blocks) => this.gateway.presence.agent(this.noteId, agent ?? "An agent", blocks),
  }

  constructor(
    private readonly gateway: PageGateway, readonly ws: WebSocket, readonly noteId: string, private readonly asker: Who,
  ) {}

  /** The person this page is counted against, once it has been let in. */
  get writer(): string {
    return this.who.id
  }

  private get by(): Author {
    return { person: this.who.id }
  }

  /**
   * Where the page stands now. It is one person's from its opening and holds one document: where either has become
   * another, it is closed and begins again.
   */
  standing(): Standing {
    const now = standingOf(this.gateway, this.asker, this.noteId)
    if ("close" in now || !this.note) return now
    if (now.writer !== this.who.id) return { close: GOING_AWAY }
    // A restore of a note that could not be opened replaces the document, and may do so while a page waits for it.
    if (this.replaced()) return { close: NOTE_CLOSE.newer }
    return now
  }

  private replaced(): boolean {
    try {
      return this.note!.document !== this.document
    } catch (error) {
      logger.warn(`The document number of note ${this.noteId} could not be read: ${String(error)}`)
      return true
    }
  }

  /**
   * Lets the page in, in the order the wire file gives: `hello`, `here`, the words still waiting to be put somewhere,
   * then the gateway's sync step 1.
   */
  open(query: URLSearchParams): void {
    const standing = this.standing()
    if ("close" in standing) return void this.finish(standing)
    this.edit = standing.edit
    this.who = { id: standing.writer, name: this.gateway.nameOf(standing.writer), kind: "person" }
    this.note = this.gateway.notes().open(this.noteId)
    const document = (this.document = this.note.document)
    this.tell({ type: "hello", version: NOTE_PROTOCOL_VERSION, document, you: this.who.id, edit: this.edit })
    // A page that has not had the document names none.
    const had = query.get(NOTE_QUERY.document)
    if (query.get(NOTE_QUERY.version) !== String(NOTE_PROTOCOL_VERSION) || (had !== null && had !== String(document))) {
      return void this.finish({ close: NOTE_CLOSE.newer })
    }
    // Listening before the document is asked for, so that nothing that happens meanwhile is missed.
    this.off = this.note.listen(this.listener, this.by)
    this.gateway.presence.join(this)
    this.handWaiting()
    void this.askWhatPageHas()
  }

  /**
   * All that is still waiting for them to put somewhere: a page takes this for the whole of it. Under every name of
   * theirs, as dismissing is, since somebody's words from before they had an account are stored under the operator's.
   */
  private handWaiting(): void {
    const slots = this.asker.slots() ?? []
    const since = historyFrom(this.gateway.db(), slots, this.noteId)
    if (since === undefined) return
    const may = (): boolean => !("close" in this.standing())
    this.handBack(slots.flatMap((person) => this.note!.unplaced({ person }, may, since) ?? []))
  }

  private async askWhatPageHas(): Promise<void> {
    await this.answering(0, async (note) => {
      const answer = await note.stateVector(this.by)
      if ("refused" in answer) return this.refused(answer.refused)
      this.give(askFrame(answer.stateVector))
    })
  }

  /* ── What the page sends ────────────────────────────────────────────────── */

  receive(data: Uint8Array, binary: boolean): void {
    if (this.closing || !this.note) return
    // A copy, which owns its memory: `readSync` counts on it.
    const frame = binary ? readNoteFrame(new Uint8Array(data)) : undefined
    if (frame?.kind === NOTE_FRAME.update) return this.take(new Uint8Array(frame.payload), true)
    const message = frame?.kind === NOTE_FRAME.sync ? readSync(frame.payload) : undefined
    if (!message) return this.refused("unreadable")
    if (message.asks) return void this.answer(new Uint8Array(message.body))
    this.take(new Uint8Array(message.body), false, message.answers)
  }

  /** The page's sync step 1: what it lacks of the note. */
  private async answer(stateVector: Uint8Array): Promise<void> {
    await this.answering(stateVector.length, async (note) => {
      const answer = await note.diff(this.by, () => !("close" in this.standing()), stateVector)
      if ("refused" in answer) return this.refused(answer.refused)
      this.give(answerFrame(answer.update))
    })
  }

  private take(update: Uint8Array, oneAction: boolean, answers?: boolean): void {
    if (!this.check()) return
    if (!this.edit) return this.refused("denied")
    const receipt = this.receipts.add()
    const how = {
      oneAction, returning: this.returning, from: this.listener, may: () => this.mayEdit(),
      applied: (result: Applied) => this.answered(receipt, result),
    }
    // The page's answer to the gateway's sync is the last of what it had on connecting.
    if (answers) this.returning = false
    void this.answering(update.length, async (note) => this.answered(receipt, await note.apply(update, this.by, how)))
  }

  private answered(receipt: Receipt, result: Applied): void {
    if ("refused" in result) return this.refused(result.refused)
    if (!("seq" in result)) return
    receipt.seq = result.seq
    this.confirm()
  }

  private mayEdit(): boolean {
    const standing = this.standing()
    return !("close" in standing) && standing.edit
  }

  /** Counts what is asked of the note until it is answered, and stops reading a person who is far ahead. */
  private async answering(bytes: number, work: (note: LiveNote) => Promise<void>): Promise<void> {
    const answered = this.gateway.load.take(this, bytes)
    try {
      await work(this.note!)
    } catch (error) {
      // A page that has left has let its hold go, and wants no answer.
      if (!this.gone) {
        logger.warn(`A page of note ${this.noteId} could not be answered: ${String(error)}`)
        this.refused("busy")
      }
    } finally {
      answered()
    }
  }

  /**
   * A page that is not being read cannot have its answer to the heartbeat's ping heard, and is not dead for that. How
   * long it goes unread is as long as the helper takes, which is limited.
   */
  liveWhileUnread(): void {
    if (this.ws.isPaused) (this.ws as WebSocket & { isAlive?: boolean }).isAlive = true
  }

  /* ── What the page is sent ──────────────────────────────────────────────── */

  private send(frame: Uint8Array): void {
    if (this.ws.readyState !== this.ws.OPEN) return
    this.gateway.load.lighten(this.writer)
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(frame)
  }

  private tell(notice: NoteNotice): void {
    this.send(noticeFrame(notice))
  }

  /** Anything of the note, and of who is on it: asked about first, every time. */
  private give(frame: Uint8Array): void {
    if (this.check()) this.send(frame)
  }

  /**
   * Words of theirs that could be put nowhere. The page offers nothing of a saved update by itself, so they are told
   * ahead of the `saved` that covers them, while closing too and whatever the reason: they are the person's own words,
   * with a block's id and nothing else of the note, so access that has just ended does not hold them back.
   */
  private handBack(items: readonly Pick<Unplaced, "id" | "block" | "text">[]): void {
    if (!items.length) return
    // Each has the id it is stored under, by which the person dismisses it.
    this.tell({ type: "unplaced", items: items.map(({ id, block, text }) => ({ id: id!, block, text })) })
  }

  /**
   * Words handed back that are in the note after all. That they are says something of the note, so only while the reader
   * may have it: a page that is not told offers them on, which loses nothing.
   */
  private withdrawOffers(items: readonly Placed[]): void {
    if (!("close" in this.standing())) this.tell({ type: "placed", items: [...items] })
  }

  here(people: NotePresence[]): void {
    this.give(noticeFrame({ type: "here", people }))
  }

  /** Says how far what the page sent is saved, which is nothing of the note and is said while closing too. */
  private confirm(): void {
    const upTo = this.receipts.upTo()
    if (upTo !== undefined) this.tell({ type: "saved", upTo })
  }

  /** Asks about access again, of a page that is closing too. False once the page is to have no more. */
  check(): boolean {
    if (this.gone) return false
    const standing = this.standing()
    if ("close" in standing) {
      void this.finish(standing)
      return false
    }
    if (this.closing) return false
    if (standing.edit !== this.edit) {
      this.edit = standing.edit
      this.tell({ type: "access", edit: this.edit })
    }
    return true
  }

  /* ── The end ────────────────────────────────────────────────────────────── */

  private refused(why: Refusal): void {
    const end = ENDS[why]
    if (end) return void this.finish(end)
    const standing = this.standing()
    if ("close" in standing) return void this.finish(standing)
    void this.finish(standing.edit ? { close: GOING_AWAY } : READ_ONLY)
  }

  /** The gateway's own close. The first reason counts, unless a later one weighs more. */
  finish(end: End): Promise<void> {
    if (!this.closing) {
      this.end = end
      this.closing = this.close()
    } else if (this.end && weight(end.close) > weight(this.end.close)) {
      this.end = end
      this.hurry?.(settleTime(end.close))
    }
    return this.closing
  }

  private async close(): Promise<void> {
    // Whatever was held back is read again, so that the other end's answer to the close is heard.
    if (this.ws.isPaused) this.ws.resume()
    if (this.note) {
      const hurried = new Promise<void>((resolve) => void (this.hurry = (ms) => void setTimeout(resolve, ms)))
      await settleWithin(settleTime(this.end!.close), Promise.race([this.note.settled(), hurried]))
      // The answers to what was applied are in by the next turn.
      await new Promise((resolve) => setImmediate(resolve))
      this.confirm()
    }
    const { close, notice } = this.end!
    if (notice) this.tell(notice)
    this.ws.close(close)
    const ws = this.ws
    setTimeout(() => ws.terminate(), CLOSE_WITHIN_MS).unref()
    this.detach()
  }

  /** Lets the note go. The connection may still be there, and counts until it is not. */
  private detach(): void {
    if (this.gone) return
    this.gone = true
    this.closing ??= Promise.resolve()
    this.off?.()
    this.note?.release()
    this.gateway.presence.leave(this)
  }

  /** The connection is over, whoever ended it. */
  left(): void {
    this.detach()
    this.gateway.left(this)
  }
}
