/**
 * What goes over a person's note's live connection, `GET /ws/human-notes/:id` (specs/025-notes-canvas:
 * contracts/gateway.md, "Live connection"). The gateway and the page both build on this file and nothing else.
 *
 * Every frame is binary: one byte that says what it is, then its payload.
 *
 * ## Opening
 *
 * The page connects with `?version=1`, and with `&document=<n>` once it has been told the note's document number. The
 * gateway sends `hello` first and then its sync step 1. The page sends its sync step 1 at once.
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
 * - What was not confirmed, the page keeps, and sends again when it next connects. Sent twice, it is in the note once.
 * - A page left unconfirmed for long on an open connection closes it and connects again.
 */

export const NOTE_PROTOCOL_VERSION = 1
export const NOTE_QUERY = { version: "version", document: "document" } as const

/** The first byte of a frame. */
export const NOTE_FRAME = {
  /** Both ways. The payload is one message as `y-protocols/sync` writes it. Never marked. */
  sync: 0,
  /** Both ways. The payload is what `encodeAwarenessUpdate` of `y-protocols/awareness` answers. */
  awareness: 1,
  /** Page to gateway. The payload is one Yjs update that holds what one input event did, and nothing else. */
  update: 2,
  /** Gateway to page. The payload is a `NoteNotice` as UTF-8 JSON. */
  notice: 3,
} as const

export type NoteFrameKind = (typeof NOTE_FRAME)[keyof typeof NOTE_FRAME]

/** The largest update either end sends in one frame. The gateway refuses a larger one as too large. */
export const NOTE_MAX_UPDATE_BYTES = 8 * 1024 * 1024

export type NoteNotice =
  /**
   * `document` changes when the note's stored document is replaced, after which an older one cannot be written from.
   * `you` is the id this person has in awareness, so that a page never shows them to themselves.
   */
  | { type: "hello"; document: number; you: string }
  | { type: "saved"; upTo: number }
  /** Words this person typed that could not be put anywhere. `block` is where they were typed, if that is known. */
  | { type: "unplaced"; items: { block: string | null; text: string }[] }
  /** Why what the page just sent was not taken. A close follows, with the code that says what the page does next. */
  | { type: "refused"; why: "large" | "read-only" }

/**
 * One entry of awareness, as the gateway sends it: it writes `who` from whom the connection is and drops everything else
 * a page put there, so a page sends an empty object. An agent's entry is there for 6 seconds after it saves.
 */
export interface NotePresence {
  who: { id: string; name: string; kind: "person" | "agent" }
  /** The blocks an agent's save touched. */
  blocks?: string[]
}

/**
 * Close codes. Any other close, a lost network included, and `busy` (1013) among them: the page keeps its document,
 * connects again and sends what is not confirmed.
 */
export const NOTE_CLOSE = {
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
  /** Past the time allowed in a minute. The page keeps its words and connects again after a minute. */
  spent: 4420,
  /** The note cannot be opened just now. */
  closed: 4422,
  /** The note takes no new writer. The page goes on showing it and offers a copy and the unconfirmed words. */
  worn: 4429,
} as const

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
