import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import type { Caller, FromWorker, ToWorker, WorkerInit } from "../protocol.js";
import type { SharedReply } from "../shared-types.js";
import { describeThrown } from "../thrown.js";
import { BackgroundRuns } from "./background.js";
import { RequestChannel } from "./channel.js";
import { createContext, runFunction, type ServerObject } from "./context.js";
import { writeAppModules } from "./modules.js";
import { codeOf } from "./own-error.js";
import { encodeResult } from "./result.js";
import { createSearches } from "./search.js";
import { readSdk, SDK_SYMBOL } from "./sdk.js";
import { applyShared, startShared } from "./shared.js";
import { runWebhook } from "./webhook.js";

/**
 * One app's gateway-side code, in a thread of its own (research R3). Calls run concurrently; the gateway keeps their
 * deadlines and ends the whole worker when one passes it.
 */

const init = workerData as WorkerInit;
const port = parentPort!;
const post = (message: FromWorker) => port.postMessage(message);

let server: ServerObject = {};
let exported: { server?: ServerObject; webhooks?: unknown; background?: unknown; search?: unknown } = {};
const background = new BackgroundRuns();
let running = 0;
/** Background runs, counted apart: one that ignores a stop is given up on. */
let tasks = 0;
let abandoned = false;
let draining = false;

function reportDrained(): void {
  if (draining && running === 0 && (tasks === 0 || abandoned) && channel.idle) post({ type: "drained" });
}

const channel: RequestChannel = new RequestChannel(post, reportDrained);

// Before the app's module is imported, so its top level can read.
startShared(init.shared, (key, op) => channel.send("shared.write", [key, op]) as Promise<SharedReply>);

const searches = createSearches(() => exported.search, post, (line) => void channel.send("log", [line]).catch(() => {}));

/** The stack, for the gateway's log. Reading it must not throw, whatever was thrown. */
function stackOf(thrown: unknown): { stack?: string } {
  try {
    const stack = (thrown as { stack?: unknown } | null | undefined)?.stack;
    return typeof stack === "string" ? { stack } : {};
  } catch {
    return {};
  }
}

function failure(callId: number, error: unknown): FromWorker {
  return { type: "result", callId, ok: false, code: codeOf(error), message: describeThrown(error), ...stackOf(error) };
}

/** A webhook and the background task run a member of their own export; every other caller runs a server function. */
function invoke(fn: string, input: unknown, caller: Caller, ctx: Record<string, unknown>): unknown {
  if (caller.kind === "webhook") return runWebhook(exported.webhooks, fn, input, ctx);
  if (caller.kind === "background") return background.run(exported.background, ctx);
  return runFunction(server, fn, input, ctx);
}

async function runCall(message: Extract<ToWorker, { type: "call" }>): Promise<void> {
  const { callId, fn, input, caller, settings } = message;
  const task = caller.kind === "background" ? 1 : 0;
  tasks += task;
  running += 1 - task;
  try {
    const ctx = createContext({ channel, server, app: { id: init.appId, dataDir: init.dataDir }, caller, settings });
    post({ type: "result", callId, ok: true, json: encodeResult(await invoke(fn, input, caller, ctx)) });
  } catch (error) {
    post(failure(callId, error));
  } finally {
    tasks -= task;
    running -= 1 - task;
    reportDrained();
  }
}

/** A promise nobody awaited must not end the worker and every call in it. The first few are logged. */
let unhandled = 0;
process.on("unhandledRejection", (reason) => {
  if (++unhandled > 5) return;
  void channel.send("log", [`unhandled rejection: ${describeThrown(reason)}`]).catch(() => {});
});

async function load(): Promise<void> {
  (globalThis as Record<symbol, unknown>)[Symbol.for(SDK_SYMBOL)] = { read: readSdk };
  fs.mkdirSync(init.dataDir, { recursive: true });
  exported = (await import(pathToFileURL(writeAppModules(init.code, init.moduleDir, init.moduleName)).href)) as typeof exported;
  server = exported.server ?? {};
}

port.on("message", (message: ToWorker) => {
  if (message.type === "call") void runCall(message);
  else if (message.type === "reply") channel.settle(message);
  else if (message.type === "shared") applyShared(message.change);
  else if (message.type === "search" || message.type === "search-abort") searches(message);
  else if (message.type === "settings") background.update(message.settings);
  else if (message.type === "abandon") {
    abandoned = true;
    post({ type: "abandoned" });
    reportDrained();
  } else {
    draining = true;
    background.stop();
    reportDrained();
  }
});

void load().then(
  () => post({ type: "ready" }),
  (error: unknown) => post({ type: "load-error", message: describeThrown(error), ...stackOf(error) }),
);
