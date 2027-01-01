/**
 * `GET /ws/human-notes/:id` (specs/025-notes-canvas: T022, contracts/gateway.md, "Live connection"), for a person at the
 * app, on the operator's gateway and a board member's own.
 *
 * Every upgrade that passes the origin check is taken up, and whoever may not have the note is then closed with the
 * reason's code: a browser shows a page nothing of a refused upgrade, and a page that comes back after losing access
 * has to be told. A note that is not there is answered as one that is not theirs.
 */
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import { WebSocketServer, type WebSocket } from "ws"
import { onUserSessionsRevoked } from "../../accounts/user-sessions.js"
import { trackHeartbeat } from "../../gateway/ws-heartbeat.js"
import { NOTE_CLOSE, NOTE_MAX_UPDATE_BYTES } from "../../shared/gateway-events.js"
import { logger } from "../../shared/logger.js"
import { onNoteChanged } from "./events.js"
import type { LiveNotes } from "./live-types.js"
import { nameOfWriter } from "./note-rows.js"
import { NotePage, type PageGateway } from "./socket-page.js"
import { Presence } from "./socket-presence.js"
import { member, operatorSide, type SignIn, type Who } from "./socket-who.js"

/** Access is asked again this often besides, which with what a close takes is within the 5 seconds of SC-010. */
const RECHECK_MS = 4_000
const MAX_PER_PERSON = 32
const MAX_PER_NOTE = 64
/**
 * Past the largest update, so that one a little over is refused as too large and the page is told so. Anything larger
 * still ends the connection before it is read.
 */
const MAX_FRAME_BYTES = 2 * NOTE_MAX_UPDATE_BYTES
/** "Service restart": the page keeps its document and connects again. */
const RESTART_CLOSE = 1012

export interface NoteSocketGateway extends SignIn {
  notes: () => LiveNotes
  notesEnabled: () => boolean
  operatorName: () => string
}

export interface NoteSockets {
  wss: WebSocketServer
  /** Takes up an upgrade whose origin has been checked. A board member's comes with the session it is signed in by. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, noteId: string, sessionId?: string): void
  /** Commits what has been accepted, says so, and closes every page. */
  close(): Promise<void>
}

/** The note a socket's address is for, or undefined for any other address. */
export const noteSocketId = (url: string): string | undefined =>
  /^\/ws\/human-notes\/([^/?]+)(?:\?.*)?$/.exec(url)?.[1]

function hasRoom(pages: ReadonlySet<NotePage>, writer: string, noteId: string): boolean {
  const others = [...pages].filter((page) => page.writer !== "")
  return others.filter((page) => page.writer === writer).length < MAX_PER_PERSON
    && others.filter((page) => page.noteId === noteId).length < MAX_PER_NOTE
}

/** A member's socket dies with their session, as every socket of theirs does (`member-sockets.ts`). */
function guard(gateway: NoteSocketGateway, ws: WebSocket, page: NotePage, sessionId: string): void {
  const guarded = {
    get readyState() {
      return ws.readyState
    },
    send: (data: string) => ws.send(data),
    // The page's own standing says which close this is; a session that has ended is one of them.
    close: () => {
      if (page.check()) void page.finish({ close: NOTE_CLOSE.signedOut })
    },
  }
  gateway.accounts.memberSockets.addGuarded(guarded, sessionId, () => !("close" in page.standing()))
  ws.on("close", () => gateway.accounts.memberSockets.remove(guarded))
}

const queryOf = (url: string): URLSearchParams => new URL(url, "http://localhost").searchParams

function accept(page: NotePage, ws: WebSocket, url: string): void {
  trackHeartbeat(ws)
  ws.on("message", (data, binary) => page.receive(data as Buffer, binary))
  ws.on("close", () => page.left())
  ws.on("error", (error) => {
    logger.warn(`The live connection of note ${page.noteId} failed: ${error.message}`)
    page.left()
  })
  try {
    page.open(queryOf(url))
  } catch (error) {
    logger.warn(`The live connection of note ${page.noteId} could not be opened: ${String(error)}`)
    ws.terminate()
    page.left()
  }
}

/** Judges every open page again, or every page of one note. */
function recheck(pages: ReadonlySet<NotePage>, noteId?: string): void {
  for (const page of pages) if (noteId === undefined || page.noteId === noteId) page.check()
}

/** Asks again when something says it should, and every few seconds whatever says so. Answers with the way to stop. */
function watch(pages: ReadonlySet<NotePage>): () => void {
  const notes = onNoteChanged((id) => recheck(pages, id))
  // In the next turn: whatever ends sessions may have more of them still to end.
  const sessions = onUserSessionsRevoked(() => void setImmediate(() => recheck(pages)))
  const timer = setInterval(() => {
    // Far more often than the heartbeat sweeps.
    for (const page of pages) page.liveWhileUnread()
    recheck(pages)
  }, RECHECK_MS)
  timer.unref()
  return () => {
    notes()
    sessions()
    clearInterval(timer)
  }
}

export function createNoteSockets(gateway: NoteSocketGateway): NoteSockets {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })
  const pages = new Set<NotePage>()
  const shared: PageGateway = {
    db: gateway.db,
    notes: gateway.notes,
    notesEnabled: gateway.notesEnabled,
    presence: new Presence(),
    nameOf: (writer) => nameOfWriter(gateway.db(), writer, gateway.operatorName()),
    hasRoom: (writer, noteId) => hasRoom(pages, writer, noteId),
    left: (page) => void pages.delete(page),
  }
  const stop = watch(pages)
  return {
    wss,
    upgrade(req, socket, head, noteId, sessionId) {
      const who: Who = sessionId === undefined ? operatorSide(gateway, req) : member(gateway, req, sessionId)
      wss.handleUpgrade(req, socket, head, (ws) => {
        const page = new NotePage(shared, ws, noteId, who)
        pages.add(page)
        if (sessionId !== undefined) guard(gateway, ws, page, sessionId)
        accept(page, ws, req.url ?? "")
      })
    },
    async close() {
      stop()
      await Promise.all([...pages].map((page) => page.finish({ close: RESTART_CLOSE })))
    },
  }
}
