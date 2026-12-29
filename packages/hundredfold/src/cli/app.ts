import type { AppDetail, AppRow } from "../apps/rows.js";
import type { TimerInfo } from "../apps/timer-store.js";
import { runAppCheck } from "../apps/check.js";
import { RESERVED_FUNCTION_NAMES } from "../apps/reserved.js";
import { gatewayBaseUrl } from "../gateway/gateway-info.js";
import { resolveLocalGatewayConnection } from "../gateway/local-gateway-connection.js";
import { resolveServerToken } from "../mcp/server.js";
import { readEnv } from "../shared/codename-env.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { wireHeader } from "../shared/wire-names.js";
import { parseInput } from "./app-input.js";
import { webhooks } from "./app-webhooks.js";
import { readSnapshot } from "./app-state.js";

/**
 * `hundredfold app ...` (contract §8), over the gateway's HTTP routes; `check` runs here and needs no gateway. A result
 * goes to stdout with exit code 0; a failure is one line on stderr naming the app, the function and the reason.
 */

export interface AppCliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
}

const USAGE = `Usage:
  hundredfold app list [--json]
  hundredfold app check <path-or-id> [--json]
  hundredfold app enable <id> | disable <id>
  hundredfold app <id> help
  hundredfold app <id> <function> [--name value ...] | --json '<input>'
  hundredfold app <id> state [key]
  hundredfold app <id> webhooks [--rotate <name>] [--history <name>] [--json]
  hundredfold app <id> timers [--json]
  hundredfold app <id> purge --yes`;

/** A failure the command ends on, as its one line. */
class CliError extends Error {}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");

interface Reply {
  status: number;
  body: any;
}

/** Where the gateway is, and how this command proves it may ask. */
function connection(io: AppCliIo): { base: string; auth: Record<string, string> } {
  const base = readEnv(io.env, "GATEWAY_URL") ?? gatewayBaseUrl(resolveLocalGatewayConnection(HUNDREDFOLD_HOME));
  const token = resolveServerToken(readEnv(io.env, "GATEWAY_TOKEN"));
  return { base, auth: token ? { authorization: `Bearer ${token}` } : {} };
}

async function request(io: AppCliIo, method: string, route: string, body?: unknown): Promise<Reply> {
  const { base, auth } = connection(io);
  const session = readEnv(io.env, "SESSION_ID");
  const headers: Record<string, string> = {
    [wireHeader("caller-kind")]: "cli",
    ...auth,
    ...(session ? { [wireHeader("session-id")]: session } : {}),
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
  let response: Response;
  try {
    response = await io.fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  } catch {
    throw new CliError(`cannot reach the gateway at ${base}; is it running?`);
  }
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    return { status: response.status, body: { error: text } };
  }
}

function reasonOf({ status, body }: Reply): string {
  const error = body?.error;
  return (typeof error === "string" ? error : error?.message) ?? `the gateway answered ${status}`;
}

const route = (id: string, tail = "") => `/api/apps/${encodeURIComponent(id)}${tail}`;

function listLine(row: AppRow): string {
  const functions = row.functions.map((fn) => fn.name).join(", ");
  const detail = row.status === "error" ? oneLine(row.error ?? "") : functions;
  return [row.id, row.status, detail].filter(Boolean).join("  ");
}

async function list(io: AppCliIo, args: string[]): Promise<void> {
  const reply = await request(io, "GET", "/api/apps");
  if (reply.status !== 200) throw new CliError(`app list: ${reasonOf(reply)}`);
  const rows = reply.body as AppRow[];
  if (args.includes("--json")) return io.out(JSON.stringify(rows, null, 2));
  io.out(rows.length > 0 ? rows.map(listLine).join("\n") : "no apps installed");
}

async function check(io: AppCliIo, args: string[]): Promise<number> {
  const target = args.find((arg) => !arg.startsWith("--"));
  if (!target) throw new CliError("app check: name an app folder or id");
  const result = await runAppCheck(target, { json: args.includes("--json") });
  if (result.exitCode === 2) io.err(result.output);
  else io.out(result.output);
  return result.exitCode;
}

async function setEnabled(io: AppCliIo, id: string | undefined, enabled: boolean): Promise<void> {
  const verb = enabled ? "enable" : "disable";
  if (!id) throw new CliError(`app ${verb}: name an app`);
  const reply = await request(io, "POST", route(id, "/enabled"), { enabled });
  if (reply.status === 404) throw new CliError(`app ${verb} ${id}: no app "${id}" is installed`);
  if (reply.status !== 200) throw new CliError(`app ${verb} ${id}: ${reasonOf(reply)}`);
  const row = reply.body as AppRow;
  const broken = enabled && row.status === "error" ? `, but it does not load: ${oneLine(row.error ?? "")}` : "";
  io.out(`${id} ${verb}d${broken}`);
}

function helpText(app: AppDetail): string {
  const functions = app.functions.flatMap((fn) => [`  ${fn.name}${fn.help ? `  ${fn.help}` : ""}`, ...(fn.input ? [`    input: ${fn.input}`] : [])]);
  return [
    `${app.name} (${app.id})${app.version ? ` ${app.version}` : ""}`,
    ...(app.skill?.trim() ? ["", app.skill.trim()] : []),
    "",
    functions.length > 0 ? "Functions:" : "No functions.",
    ...functions,
  ].join("\n");
}

/** An app that is on and loads; unknown and disabled answer alike. `what` is the word the command was asked with. */
async function enabledApp(io: AppCliIo, id: string, what: string): Promise<AppDetail> {
  const reply = await request(io, "GET", route(id));
  const app = reply.body as AppDetail;
  if (reply.status === 404 || (reply.status === 200 && !app.enabled)) throw new CliError(`${id} ${what}: no app "${id}" is enabled`);
  if (reply.status !== 200) throw new CliError(`${id} ${what}: ${reasonOf(reply)}`);
  if (app.status === "error") throw new CliError(`${id} ${what}: ${oneLine(app.error ?? "does not load")}`);
  return app;
}

async function help(io: AppCliIo, id: string): Promise<void> {
  io.out(helpText(await enabledApp(io, id, "help")));
}

async function sharedKey(io: AppCliIo, id: string, key: string): Promise<unknown> {
  const reply = await request(io, "GET", route(id, `/shared/${encodeURIComponent(key)}`));
  if (reply.status === 404) throw new CliError(`${id} state: the app has no shared data "${key}"`);
  if (reply.status !== 200) throw new CliError(`${id} state: ${oneLine(reasonOf(reply))}`);
  return reply.body;
}

async function allShared(io: AppCliIo, id: string): Promise<unknown> {
  const { base, auth } = connection(io);
  try {
    return await readSnapshot(`${base}${route(id, "/shared")}`, auth);
  } catch (err) {
    throw new CliError(`${id} state: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function state(io: AppCliIo, id: string, args: string[]): Promise<void> {
  if (args.length > 1) throw new CliError(`${id} state: name at most one key`);
  await enabledApp(io, id, "state");
  const [key] = args;
  io.out(JSON.stringify(key === undefined ? await allShared(io, id) : await sharedKey(io, id, key), null, 2));
}

function timerLine(timer: TimerInfo): string {
  const payload = timer.payload === undefined ? "" : JSON.stringify(timer.payload);
  return [new Date(timer.dueAt).toISOString(), timer.key, timer.fn, payload, timer.interrupted ? "(interrupted)" : ""].filter(Boolean).join("  ");
}

async function timers(io: AppCliIo, id: string, args: string[]): Promise<void> {
  const reply = await request(io, "GET", route(id, "/timers"));
  if (reply.status === 404) throw new CliError(`${id} timers: no app "${id}" is installed`);
  if (reply.status !== 200) throw new CliError(`${id} timers: ${reasonOf(reply)}`);
  const waiting = reply.body as TimerInfo[];
  if (args.includes("--json")) return io.out(JSON.stringify(waiting, null, 2));
  io.out(waiting.length > 0 ? waiting.map(timerLine).join("\n") : "no timers waiting");
}

async function purge(io: AppCliIo, id: string, args: string[]): Promise<void> {
  if (args.length !== 1 || args[0] !== "--yes") throw new CliError(`${id} purge: this deletes the app's stored data and webhook history, and changes its webhook addresses; run it again with --yes`);
  const reply = await request(io, "DELETE", route(id, "/data"));
  if (reply.status === 404) throw new CliError(`${id} purge: no app "${id}" is installed`);
  if (reply.status !== 204) throw new CliError(`${id} purge: ${reasonOf(reply)}`);
  io.out(`${id}: stored data deleted; any webhook addresses it had have changed`);
}

async function call(io: AppCliIo, id: string, fn: string, args: string[]): Promise<void> {
  const parsed = parseInput(args);
  if (!parsed.ok) throw new CliError(`${id} ${fn}: ${parsed.error}`);
  const reply = await request(io, "POST", route(id, `/call/${encodeURIComponent(fn)}`), parsed.input);
  if (reply.status !== 200) throw new CliError(`${id} ${fn}: ${oneLine(reasonOf(reply))}`);
  io.out(JSON.stringify(reply.body.result, null, 2));
}

async function appCommand(io: AppCliIo, id: string, rest: string[]): Promise<void> {
  const [word, ...args] = rest;
  if (word === undefined || word === "help") return help(io, id);
  if (word === "purge") return purge(io, id, args);
  if (word === "timers") return timers(io, id, args);
  if (word === "state") return state(io, id, args);
  if (word === "webhooks") return webhooks({ id, args, out: io.out, request: (method, tail) => request(io, method, route(id, tail)) });
  if (RESERVED_FUNCTION_NAMES.has(word)) throw new CliError(`${id} ${word}: not available in this version`);
  return call(io, id, word, args);
}

async function dispatch(io: AppCliIo, args: string[]): Promise<number> {
  const [word, ...rest] = args;
  if (word === undefined || word === "help" || word === "--help" || word === "-h") io.out(USAGE);
  else if (word === "list") await list(io, rest);
  else if (word === "check") return check(io, rest);
  else if (word === "enable" || word === "disable") await setEnabled(io, rest[0], word === "enable");
  else await appCommand(io, word, rest);
  return 0;
}

function processIo(env: NodeJS.ProcessEnv = process.env): AppCliIo {
  return {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    env,
    fetch: (input, init) => fetch(input, init),
  };
}

/** Run one `hundredfold app` command and return its exit code. */
export async function runApp(args: string[], io: AppCliIo = processIo()): Promise<number> {
  try {
    return await dispatch(io, args);
  } catch (err) {
    io.err(oneLine(err instanceof Error ? err.message : String(err)));
    return 1;
  }
}
