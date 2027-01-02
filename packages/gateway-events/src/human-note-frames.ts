/**
 * What goes over a person's note's live connection, `GET /ws/human-notes/:id` (specs/025-notes-canvas:
 * contracts/gateway.md, "Live connection"). The gateway and the page both build on this file and nothing else.
 *
 * Every frame is binary: one byte that says what it is, then its payload.
 *
 * ## Opening
 *
 * The page connects with `?version=1`, and with `&document=<n>` once it has been told the note's document number. The
 * gateway sends `hello` first, then `here`, the `unplaced` words still waiting for this person, and its sync step 1. The
 * page sends its sync step 1 at once. A page whose version or document number is not the gateway's is sent `hello`, and
 * then closed with `NOTE_CLOSE.newer`.
 *
 * The page sends no update before the gateway's step 1 has arrived. Then it sends what it still holds from before,
 * oldest first, each as it was kept (marked or not), then its step 2, and from then on each change as it is made. A page
 * whose person may only read sends no update at all, its step 2 included.
 *
 * ## What is saved
 *
 * The usual sync does not say it: a deletion moves no state vector, and a step 2 answers with neither a vector nor a
 * receipt. So the gateway says `saved`. The page's frames that carry an update (`update`, and a sync step 2 or update)
 * are numbered from 1 on each connection, by both ends counting; nothing of the number is sent. `saved { upTo }` says
 * that every one up to that number is committed to the database. It only grows.
 *
 * - A frame that waits for something the note lacks holds back every number after it until it has been applied.
 * - A frame that changes nothing is counted and confirmed like any other.
 * - Words of a frame that could be put nowhere are told in `unplaced` before the `saved` that covers it. The page offers
 *   nothing of a confirmed frame by itself, so what is not told this way is lost. The exception is a caption or a name,
 *   which `unplaced` does not carry: the page offers one the note does not hold when its `saved` arrives.
 * - What was not confirmed, the page keeps, and sends again when it next connects. Sent twice, it is in the note once.
 * - A page left unconfirmed for `NOTE_SILENCE_MS` on an open connection closes it and connects again. If that happens
 *   again before anything is confirmed, it waits longer each time, so that reconnecting does not add to what is slow.
 *
 * ## Before a close
 *
 * Before any close the gateway makes itself, it commits what it had accepted and sends the last `saved`. Otherwise the
 * page would offer back words that are in the note.
 */

export const NOTE_PROTOCOL_VERSION = 1
export const NOTE_QUERY = { version: "version", document: "document" } as const

/** The first byte of a frame. Nothing of awareness goes over: the gateway knows who is connected, and says so in `here`. */
export const NOTE_FRAME = {
  /** Both ways. The payload is one message as `y-protocols/sync` writes it. Never marked. */
  sync: 0,
  /** Page to gateway. One Yjs update that holds what one input event did, or one press on a canvas, and nothing else. */
  update: 1,
  /** Gateway to page. The payload is a `NoteNotice` as UTF-8 JSON. */
  notice: 2,
} as const

export type NoteFrameKind = (typeof NOTE_FRAME)[keyof typeof NOTE_FRAME]

/** The largest update either end sends in one frame. The gateway refuses a larger one as too large. */
export const NOTE_MAX_UPDATE_BYTES = 8 * 1024 * 1024

/** A page ignores a notice whose `type` it does not know. */
export type NoteNotice =
  /**
   * `version` is the gateway's `NOTE_PROTOCOL_VERSION`: one that is not the page's reloads the app. `document` is an
   * opaque number that changes when the note's stored document is replaced: another one than the page's has the note
   * loaded afresh. `you` is this person's id in `here`, so that a page never shows them to themselves. `edit` says
   * whether they may edit now.
   */
  | { type: "hello"; version: number; document: number; you: string; edit: boolean }
  /** Sent when whether this person may edit changes. The page changes over where it is. */
  | { type: "access"; edit: boolean }
  | { type: "saved"; upTo: number }
  /** Who has the note open, the whole list, at opening and at each change. */
  | { type: "here"; people: NotePresence[] }
  /**
   * Words this person typed that could not be put anywhere: as they are found, and those still waiting when a page
   * opens. `id` is what the person dismisses one by. `block` is where they were typed, if that is known.
   */
  | { type: "unplaced"; items: NoteUnplaced[] }
  /**
   * Of words told in `unplaced`, some are now in the note, as where the person's own split of them was on its way. By the
   * id they were told under: `text` is what is still unplaced, and "" means the offer goes. It may name an id the page
   * never had or has dismissed.
   */
  | { type: "placed"; items: { id: string; text: string }[] }
  /**
   * Why what the page just sent was not taken, where the page has to say why. `NOTE_CLOSE.refused` follows. Any other
   * refusal is that close alone.
   */
  | { type: "refused"; why: "large" | "read-only" }

export interface NoteUnplaced {
  id: string
  block: string | null
  text: string
}

/** One who has the note open. An agent is there for 6 seconds after it saves, with the blocks its save touched. */
export interface NotePresence {
  who: { id: string; name: string; kind: "person" | "agent" }
  blocks?: string[]
}

/**
 * Close codes. Any other close, a lost network included, and `busy` (1013) among them: the page keeps its document,
 * connects again and sends what is not confirmed.
 */
export const NOTE_CLOSE = {
  /** The standard code for a message past what the socket takes, which closes before a notice can go. */
  tooBig: 1009,
  /** An update was refused. The page loads the note afresh before it writes again. */
  refused: 4400,
  /** Signed out. */
  signedOut: 4401,
  /** Access was taken back. The page closes the note and offers the person's unconfirmed words. */
  denied: 4403,
  /** Deleted. The owner is offered Restore. */
  deleted: 4404,
  /** The gateway speaks a newer version, or the document has been replaced. The page reloads before it writes. */
  newer: 4409,
  /** Past the time allowed for now. The page keeps its words, and connects again each minute until it is let in. */
  spent: 4420,
  /** The note cannot be opened just now. */
  closed: 4422,
  /** The note takes no new writer. The page goes on showing it and offers a copy and the unconfirmed words. */
  worn: 4429,
} as const

/** How long an open connection may leave an update unconfirmed before the page gives it up and connects again. */
export const NOTE_SILENCE_MS = 30_000

/** How long the page waits before it connects again after `NOTE_CLOSE.spent`. */
export const NOTE_SPENT_WAIT_MS = 60_000

export function noteFrame(kind: NoteFrameKind, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(payload.length + 1)
  frame[0] = kind
  frame.set(payload, 1)
  return frame
}

/** Undefined for an empty frame and for one of no known kind. */
export function readNoteFrame(frame: Uint8Array): { kind: NoteFrameKind; payload: Uint8Array } | undefined {
  const kind = frame[0]
  if (kind === undefined || !(Object.values(NOTE_FRAME) as number[]).includes(kind)) return undefined
  return { kind: kind as NoteFrameKind, payload: frame.subarray(1) }
}

export const noticeFrame = (notice: NoteNotice): Uint8Array<ArrayBuffer> =>
  noteFrame(NOTE_FRAME.notice, new TextEncoder().encode(JSON.stringify(notice)))

/** For the page, which trusts its gateway: the JSON is not checked past being read. */
export const readNotice = (payload: Uint8Array): NoteNotice => JSON.parse(new TextDecoder().decode(payload)) as NoteNotice
