import type { IncomingMessage, ServerResponse } from "node:http";
import { asNoteBehind, behindStart, joinNoteBehind, type Behind } from "../calendar/privacy/session-people.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";
import { createSession, getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import type { Employee, HundredfoldConfig, Session } from "../shared/types.js";
import { findTerminalHost, listTerminalHosts, type TerminalHostList } from "../terminals/hosts.js";
import { isTerminalSession, TERMINAL_SESSION_ENGINE, TERMINAL_SESSION_SOURCE } from "../terminals/session.js";
import { readJsonBody } from "./http-helpers.js";
import { json, type ParsedRoute } from "./route-helpers.js";

export interface TerminalApiOptions {
  getConfig: () => HundredfoldConfig;
  employees: () => Iterable<Employee>;
  /** True only for the operator: a shell is never handed to an agent session. */
  isOperator: () => boolean;
  /** True for a session the caller may not open, which is as unknown to them here as everywhere (call C38). */
  isClosed: (sessionId: string) => boolean;
  serialize: (session: Session) => unknown;
  /** Who opens it (call C85): the person behind the request, recorded with the console as it is made. */
  behind: () => Behind;
  onCreated: (session: Session) => void;
}

const OPERATOR_ONLY = "Terminals are operator-only; an agent session cannot open a shell.";

export function terminalHostsFor(options: Pick<TerminalApiOptions, "getConfig" | "employees">): TerminalHostList {
  return listTerminalHosts(options.getConfig(), options.employees());
}

/**
 * `GET /api/terminals/hosts` — the machines a terminal can open on.
 * `POST /api/terminals { hostId, parentSessionId? }` — create a terminal session on one; its shell
 * starts when the web view attaches to `/ws/pty/:id`. `parentSessionId` is the chat the console was opened
 * from; it is kept only when that session exists, is open to the caller and is no terminal itself, and otherwise
 * the console is created without a parent rather than refused.
 */
export async function handleTerminalApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: TerminalApiOptions,
): Promise<boolean> {
  const { method, pathname } = route;
  if (pathname !== "/api/terminals/hosts" && pathname !== "/api/terminals") return false;
  if (!options.isOperator()) return refuse(res, 403, OPERATOR_ONLY);
  if (method === "GET" && pathname === "/api/terminals/hosts") {
    json(res, terminalHostsFor(options));
    return true;
  }
  if (method === "POST" && pathname === "/api/terminals") return createTerminal(req, res, options);
  return refuse(res, 405, "Method not allowed");
}

/** The requested parent chat, if it names a session the caller may open and is a chat (a console opened from a
 *  console links to nothing); anything else is no parent. */
function knownParentSession(requested: unknown, isClosed: TerminalApiOptions["isClosed"]): string | undefined {
  const id = typeof requested === "string" ? requested.trim() : "";
  const parent = id && !isClosed(id) ? getSession(id) : undefined;
  return parent && !isTerminalSession(parent) ? id : undefined;
}

async function createTerminal(req: IncomingMessage, res: ServerResponse, options: TerminalApiOptions): Promise<true> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return true;
  const body = (parsed.body ?? {}) as Record<string, unknown>;
  const list = terminalHostsFor(options);
  if (!list.enabled) return refuse(res, 409, list.disabledReason ?? "Terminals are off.");
  const host = findTerminalHost(list, typeof body.hostId === "string" ? body.hostId : undefined);
  if (!host) return refuse(res, 404, `Unknown terminal host "${String(body.hostId ?? "")}"`);
  const parentSessionId = knownParentSession(body.parentSessionId, options.isClosed);
  const session = createSession({
    engine: TERMINAL_SESSION_ENGINE,
    source: TERMINAL_SESSION_SOURCE,
    sourceRef: host.id,
    // Unique per terminal: the queue and callback machinery key on it.
    sessionKey: `terminal:${host.id}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    employee: null,
    title: host.label,
    people: behindStart(initDb(), options.behind(), parentSessionId),
    noteBehind: joinNoteBehind(asNoteBehind(options.behind()), parentSessionId ? peopleBehindChat(initDb(), parentSessionId) : undefined),
    ...(parentSessionId ? { parentSessionId } : {}),
  });
  options.onCreated(session);
  json(res, options.serialize(session), 201);
  return true;
}

function refuse(res: ServerResponse, status: number, error: string): true {
  json(res, { error }, status);
  return true;
}
