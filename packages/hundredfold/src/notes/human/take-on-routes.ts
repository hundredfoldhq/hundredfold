/**
 * The three `instruction-authors` routes (specs/025-notes-canvas/contracts/gateway.md). Taking a text on lets its agents
 * read the operator's notes, so all three are for the operator at their own app (FR-036): an agent, a chat, the gateway's
 * token, anybody else signed in and a board member are answered as for a route that is not there.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { loadJobs } from "../../cron/jobs.js"
import { badRequest, json, matchRoute, notFound } from "../../gateway/route-helpers.js"
import { logger } from "../../shared/logger.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { appReader } from "./access.js"
import { writerOf } from "./note-rows.js"
import { fields, type Ask, type NoteGateway } from "./route-ask.js"
import { jobsAndHooksToTake, takeJobOrHook, takeTodo, todoState, type JobOrHookKind, type Source } from "./take-on.js"

export interface TakeOnGateway extends NoteGateway {
  /** The config's `hooks` block as the gateway has it. */
  hooks: unknown
  /** Whether whoever is asking may open this Todo, private boards and all. */
  canReadTodo: (id: string) => boolean
}

export type TakeOnRoute = { kind: "list" } | { kind: "todo"; id: string } | { kind: "own"; text: string; ref: string }

export function takeOnRoute(method: string, pathname: string): TakeOnRoute | undefined {
  if (method === "GET") {
    if (pathname === "/api/instruction-authors") return { kind: "list" }
    const todo = matchRoute("/api/instruction-authors/todo/:id", pathname)
    return todo ? { kind: "todo", id: todo.id! } : undefined
  }
  const own = method === "POST" ? matchRoute("/api/instruction-authors/:kind/:ref/own", pathname) : null
  return own ? { kind: "own", text: own.kind!, ref: own.ref! } : undefined
}

const JOB_OR_HOOK: ReadonlySet<string> = new Set<JobOrHookKind>(["cron", "board_hook", "calendar_hook"])

interface TakeAsk extends Ask { gateway: TakeOnGateway }

const source = ({ gateway }: TakeAsk): Source => ({ jobs: loadJobs(), hooks: gateway.hooks })

const CHANGED = "It has changed since you saw it. Read it again."
const SOMEBODY_ELSE = "Somebody else wrote on this Todo, so it cannot be taken on."

function ownTodo(ask: TakeAsk, id: string, fingerprint: unknown, person: string): void {
  const { db, canReadTodo } = ask.gateway
  const taken = canReadTodo(id) ? takeTodo(db, id, fingerprint, person) : { unknown: true as const }
  if ("unknown" in taken) return notFound(ask.res)
  if ("done" in taken) return json(ask.res, { taken: true })
  json(ask.res, { error: taken.changed.state === "somebody_else" ? SOMEBODY_ELSE : CHANGED, todo: taken.changed }, 409)
}

function ownJobOrHook(ask: TakeAsk, asked: { kind: JobOrHookKind; ref: string; fingerprint: unknown }, person: string): void {
  const taken = takeJobOrHook(ask.gateway.db, source(ask), asked, person)
  if ("unknown" in taken) return notFound(ask.res)
  if ("done" in taken) return json(ask.res, { taken: true })
  json(ask.res, { error: CHANGED, item: taken.changed }, 409)
}

async function own(ask: TakeAsk, text: string, ref: string): Promise<void> {
  if (text !== "todo" && !JOB_OR_HOOK.has(text)) return notFound(ask.res)
  const body = await fields(ask)
  if (!body) return
  // Reading the body takes a while, and who is asking is judged as they now are.
  const slots = ask.slots()
  if (!slots.includes(OPERATOR_ASSIGNEE)) return notFound(ask.res)
  const { fingerprint } = body
  if (typeof fingerprint !== "string") return badRequest(ask.res, "Send the fingerprint of the text you were shown")
  // The account that clicked, and never `@operator` for it: another owner's click must not become the operator's later.
  const person = writerOf(slots)
  logger.info(`Taking on the ${text} ${ref} for ${person}`)
  if (text === "todo") return ownTodo(ask, ref, fingerprint, person)
  ownJobOrHook(ask, { kind: text as JobOrHookKind, ref, fingerprint }, person)
}

export async function answerTakeOnRoute(req: IncomingMessage, res: ServerResponse, route: TakeOnRoute, gateway: TakeOnGateway): Promise<void> {
  if (!gateway.notesEnabled) return json(res, { error: "Notes are not enabled" }, 404)
  const slots = (): readonly string[] => {
    const reader = appReader(gateway.db, { ...gateway, req })
    return reader.kind === "person" ? reader.slots : []
  }
  if (!slots().includes(OPERATOR_ASSIGNEE)) return notFound(res)
  const ask: TakeAsk = { req, res, gateway, slots }
  if (route.kind === "list") return json(res, { items: jobsAndHooksToTake(gateway.db, source(ask)) })
  if (route.kind === "own") return own(ask, route.text, route.ref)
  const state = gateway.canReadTodo(route.id) ? todoState(gateway.db, route.id) : undefined
  return state ? json(res, state) : notFound(res)
}
