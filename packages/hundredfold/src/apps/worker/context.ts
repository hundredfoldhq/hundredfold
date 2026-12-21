import { format } from "node:util";
import { storageText } from "../limits.js";
import type { Caller } from "../protocol.js";
import type { RequestChannel } from "./channel.js";
import { ownError } from "./own-error.js";
import { sessionsOf, timersOf } from "./timers-sessions.js";

/** `ctx` as a server function sees it (contract §3). Every verb is a request to the gateway, so every one is a promise. */

export type ServerObject = Record<string, unknown>;

export interface ContextInput {
  channel: RequestChannel;
  server: ServerObject;
  app: { id: string; dataDir: string };
  caller: Caller;
  settings: Record<string, unknown>;
}

/** Only a bound on what crosses to the gateway: the line is cut there, after secrets are hidden. */
const LOG_POST_LIMIT = 64 * 1024;
const HOST_VERBS: Record<string, readonly string[]> = {
  todos: ["list", "create", "comment"],
  sessions: ["spawn"],
  employees: ["list"],
  notes: ["list", "read", "create"],
  connectors: ["send"],
  cron: ["jobs", "runs"],
  knowledge: ["search"],
};

const ignore = () => {};

function hostOf(channel: RequestChannel): Record<string, unknown> {
  const host: Record<string, unknown> = Object.fromEntries(
    Object.entries(HOST_VERBS).map(([group, verbs]) => [
      group,
      Object.fromEntries(verbs.map((verb) => [verb, (...args: unknown[]) => channel.send(`host.${group}.${verb}`, args)])),
    ]),
  );
  // Never rejects: a dropped notice is not worth failing a call over.
  host.notify = (...args: unknown[]) => channel.send("host.notify", args).then(ignore, ignore);
  return host;
}

export function createContext(input: ContextInput): Record<string, unknown> {
  const { channel, server, app, caller, settings } = input;
  const ctx: Record<string, unknown> = {
    app,
    caller,
    settings,
    log: (...args: unknown[]) => void channel.send("log", [format(...args).slice(0, LOG_POST_LIMIT)]).catch(ignore),
    storage: {
      get: (key: string) => channel.send("storage.get", [key]),
      // What is measured is what is posted, so an oversize value is never copied to the gateway's thread.
      set: async (key: string, value: unknown) => channel.send("storage.set", [key, JSON.parse(storageText(key, value))]),
      delete: (key: string) => channel.send("storage.delete", [key]),
    },
    host: hostOf(channel),
    timers: timersOf(channel, caller),
    sessions: sessionsOf(channel, caller),
  };
  // This app's own functions, internal ones too, called with the input alone and the same caller.
  ctx.server = Object.fromEntries(Object.keys(server).map((name) => [name, async (value: unknown) => runFunction(server, name, value, ctx)]));
  return ctx;
}

/** Call one member of the app's `server` object, never anything it inherits. */
export function runFunction(server: ServerObject, name: string, input: unknown, ctx: Record<string, unknown>): unknown {
  const fn = Object.hasOwn(server, name) ? server[name] : undefined;
  if (typeof fn !== "function") throw ownError("not-found", `there is no server function "${name}"`);
  return (fn as (input: unknown, ctx: unknown) => unknown).call(server, input === undefined ? {} : input, ctx);
}
