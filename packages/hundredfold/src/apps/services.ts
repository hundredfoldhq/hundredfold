import { logger } from "../shared/logger.js";
import { scrubSecretValues } from "../shared/secret-values.js";
import { createHost, type Host } from "./host/index.js";
import type { SessionRequests } from "./side-sessions.js";
import { appStorage } from "./storage.js";
import type { TimerRequests } from "./timer-requests.js";

/** What the gateway does for a worker's `ctx` requests. A request names one of these; there is nothing else to reach. */

type Operation = (appId: string, host: Host, args: unknown[], services: AppServices) => unknown;

/** What needs the running gateway's apps: its timers, and the sessions they start and talk to. */
export interface AppServices {
  timers: TimerRequests;
  sessions: SessionRequests;
}

/** The arguments arrived from a worker; each verb is typed by the SDK the app was written against. */
const arg = <T>(args: unknown[], index = 0) => args[index] as T;

function storageKey(args: unknown[]): string {
  const key = args[0];
  if (typeof key !== "string") throw new TypeError("a storage key must be a string");
  return key;
}

/** The columns the SDK's `SessionSummary` names, and no others of the session row. */
const SESSION_FIELDS = ["id", "engine", "model", "employee", "title", "status", "source", "sourceRef", "parentSessionId", "createdAt", "lastActivity", "lastError"] as const;

async function spawn(host: Host, request: unknown): Promise<Record<string, unknown>> {
  const session = await host.sessions.spawn(request as Parameters<Host["sessions"]["spawn"]>[0]);
  return Object.fromEntries(SESSION_FIELDS.map((field) => [field, session[field] ?? null]));
}

const LOG_LIMIT = 8_000;

const NOTICE_LEVELS = ["info", "warning", "error"] as const;

const OPERATIONS: Record<string, Operation> = {
  "storage.get": (id, _host, args) => appStorage(id).get(storageKey(args)),
  "storage.set": (id, _host, args) => appStorage(id).set(storageKey(args), args[1]),
  "storage.delete": (id, _host, args) => appStorage(id).delete(storageKey(args)),
  "timers.set": (id, _host, args, { timers }) => timers.set(id, arg(args)),
  "timers.cancel": (id, _host, args, { timers }) => timers.cancel(id, args[0]),
  "timers.list": (id, _host, _args, { timers }) => timers.list(id),
  "sessions.message": (id, _host, args, { sessions }) => sessions.message(id, args[0], args[1]),
  "sessions.start": (id, _host, args, { sessions }) => sessions.start(id, arg(args), arg(args, 1)),
  // Hidden before it is cut: a cut through a secret would leave most of it.
  log: (id, _host, args) => logger.info(`[app:${id}] ${scrubSecretValues(String(args[0])).slice(0, LOG_LIMIT)}`),
  "host.todos.list": (_id, host, args) => host.todos.list(arg(args)),
  "host.todos.create": (_id, host, args) => host.todos.create(arg(args)),
  "host.todos.comment": (_id, host, args) => host.todos.comment(arg(args), arg(args, 1)),
  "host.sessions.spawn": (_id, host, args) => spawn(host, args[0]),
  "host.employees.list": (_id, host) => host.employees.list(),
  "host.notes.list": (_id, host, args) => host.notes.list(arg(args)),
  "host.notes.read": (_id, host, args) => host.notes.read(arg(args)),
  "host.notes.create": (_id, host, args) => host.notes.create(arg(args)),
  "host.connectors.send": (_id, host, args) => host.connectors.send(arg(args), arg(args, 1)),
  "host.cron.jobs": (_id, host) => host.cron.jobs(),
  "host.cron.runs": (_id, host, args) => host.cron.runs(arg(args), arg(args, 1)),
  "host.knowledge.search": (_id, host, args) => host.knowledge.search(arg(args)),
  // A level the dashboard does not know would have its frame dropped, so it is shown as information.
  "host.notify": (_id, host, args) => host.notify(scrubSecretValues(String(args[0])), NOTICE_LEVELS.find((level) => level === args[1]) ?? "info"),
};

export function requestHandler(services: AppServices): (appId: string, op: string, args: unknown[]) => unknown {
  return (appId, op, args) => {
    const operation = Object.hasOwn(OPERATIONS, op) ? OPERATIONS[op] : undefined;
    if (!operation) throw new Error(`unknown request "${op}"`);
    return operation(appId, createHost({ kind: "app", id: appId }), args, services);
  };
}
