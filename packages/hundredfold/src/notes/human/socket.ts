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
import { Load } from "./socket-load.js"
import { NotePage, RESTART_CLOSE, settleWithin, type PageGateway } from "./socket-page.js"
import { Presence } from "./socket-presence.js"
import { standingOf } from "./socket-standing.js"
import { member, operatorSide, type SignIn, type Who } from "./socket-who.js"

/** Access is asked again this often besides, which with what a close takes is within the 5 seconds of SC-010. */
const RECHECK_MS = 4_000
const MAX_PER_PERSON = 32
const MAX_PER_NOTE = 64
/**
 * Past the largest update, so that one a little over is refused as too large and the page is told so. Anything larger
 * still ends the connection before it is read.
 */
const MAX_FRAME_BYTES = NOTE_MAX_UPDATE_BYTES + 64 * 1024
/** Whoever is turned away is read no further than this, and their connection is not kept waiting on them. */
const TURNED_AWAY_FRAME_BYTES = 1024
const TURNED_AWAY_MS = 1_000
/** What a stop gives the pages: to be told what is saved, then to answer the close. */
const STOP_SETTLE_MS = 2_000
const STOP_CLOSE_MS = 500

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

/**
 * Closes a connection that is not let in, with the reason's code, and reads next to nothing from it.
 */
function turnAway(ws: WebSocket, close: number): void {
  ws.on("error", () => {})
  ws.close(close)
  const timer = setTimeout(() => ws.terminate(), TURNED_AWAY_MS)
  timer.unref()
  ws.on("close", () => clearTimeout(timer))
}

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

/** Ends every connection of these servers, once each has had a moment to answer its close. */
async function endAll(servers: readonly WebSocketServer[]): Promise<void> {
  const open = () => servers.flatMap((server) => [...server.clients])
  const closed = open().map((ws) => new Promise<void>((resolve) => void ws.once("close", () => resolve())))
  await settleWithin(STOP_CLOSE_MS, Promise.all(closed).then(() => {}))
  // The HTTP server waits for every connection it has.
  for (const ws of open()) ws.terminate()
}

export function createNoteSockets(gateway: NoteSocketGateway): NoteSockets {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES })
  const refused = new WebSocketServer({ noServer: true, maxPayload: TURNED_AWAY_FRAME_BYTES })
  let stopping = false
  const pages = new Set<NotePage>()
  const shared: PageGateway = {
    db: gateway.db,
    notes: gateway.notes,
    notesEnabled: gateway.notesEnabled,
    presence: new Presence(),
    nameOf: (writer) => nameOfWriter(gateway.db(), writer, gateway.operatorName()),
    load: new Load(() => pages),
    left: (page) => void pages.delete(page),
  }
  const stop = watch(pages)
  /** The close code for whoever is not to be let in. */
  const refusal = (who: Who, noteId: string): number | undefined => {
    const standing = standingOf(shared, who, noteId)
    if ("close" in standing) return standing.close
    return hasRoom(pages, standing.writer, noteId) ? undefined : NOTE_CLOSE.spent
  }
  return {
    wss,
    upgrade(req, socket, head, noteId, sessionId) {
      // The notes may be closing.
      if (stopping) return void socket.destroy()
      const who: Who = sessionId === undefined ? operatorSide(gateway, req) : member(gateway, req, sessionId)
      const close = refusal(who, noteId)
      if (close !== undefined) return void refused.handleUpgrade(req, socket, head, (ws) => turnAway(ws, close))
      wss.handleUpgrade(req, socket, head, (ws) => {
        const page = new NotePage(shared, ws, noteId, who)
        pages.add(page)
        if (sessionId !== undefined) guard(gateway, ws, page, sessionId)
        accept(page, ws, req.url ?? "")
      })
    },
    async close() {
      stopping = true
      stop()
      // A page already closing for another reason may be waiting longer than the gateway has.
      const told = Promise.all([...pages].map((page) => page.finish({ close: RESTART_CLOSE })))
      await settleWithin(STOP_SETTLE_MS, told.then(() => {}))
      await endAll([wss, refused])
    },
  }
}
