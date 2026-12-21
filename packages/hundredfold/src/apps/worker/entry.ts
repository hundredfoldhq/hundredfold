import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import type { CallErrorCode, FromWorker, ToWorker, WorkerInit } from "../protocol.js";
import { RequestChannel } from "./channel.js";
import { createContext, runFunction, type ServerObject } from "./context.js";
import { writeAppModules } from "./modules.js";
import { encodeResult } from "./result.js";
import { readSdk, SDK_SYMBOL } from "./sdk.js";

/**
 * One app's gateway-side code, in a thread of its own (research R3). Calls run concurrently; the gateway keeps their
 * deadlines and ends the whole worker when one passes it.
 */

const init = workerData as WorkerInit;
const port = parentPort!;
const post = (message: FromWorker) => port.postMessage(message);

let server: ServerObject = {};
let running = 0;
let draining = false;

function reportDrained(): void {
  if (draining && running === 0 && channel.idle) post({ type: "drained" });
}

const channel: RequestChannel = new RequestChannel(post, reportDrained);

const CODES: ReadonlySet<string> = new Set<CallErrorCode>(["not-found", "timeout", "worker-stopped", "backpressure"]);

function failure(callId: number, error: unknown): FromWorker {
  const { message, stack, code } = (error ?? {}) as { message?: unknown; stack?: unknown; code?: unknown };
  return {
    type: "result",
    callId,
    ok: false,
    code: typeof code === "string" && CODES.has(code) ? (code as CallErrorCode) : "failed",
    message: typeof message === "string" && message ? message : format(error),
    ...(typeof stack === "string" ? { stack } : {}),
  };
}

async function runCall(message: Extract<ToWorker, { type: "call" }>): Promise<void> {
  const { callId, fn, input, caller, settings } = message;
  running++;
  try {
    const ctx = createContext({ channel, server, app: { id: init.appId, dataDir: init.dataDir }, caller, settings });
    post({ type: "result", callId, ok: true, json: encodeResult(await runFunction(server, fn, input, ctx)) });
  } catch (error) {
    post(failure(callId, error));
  } finally {
    running--;
    reportDrained();
  }
}

/** A promise nobody awaited must not end the worker and every call in it. The first few are logged. */
let unhandled = 0;
process.on("unhandledRejection", (reason) => {
  if (++unhandled > 5) return;
  void channel.send("log", [`unhandled rejection: ${format(reason).slice(0, 2_000)}`]).catch(() => {});
});

async function load(): Promise<void> {
  (globalThis as Record<symbol, unknown>)[Symbol.for(SDK_SYMBOL)] = { read: readSdk };
  fs.mkdirSync(init.dataDir, { recursive: true });
  const module = (await import(pathToFileURL(writeAppModules(init.code, init.moduleDir, init.moduleName)).href)) as { server?: ServerObject };
  server = module.server ?? {};
}

port.on("message", (message: ToWorker) => {
  if (message.type === "call") void runCall(message);
  else if (message.type === "reply") channel.settle(message);
  else {
    draining = true;
    reportDrained();
  }
});

void load().then(
  () => post({ type: "ready" }),
  (error: unknown) => {
    const { message, stack } = (error ?? {}) as { message?: string; stack?: string };
    post({ type: "load-error", message: message ?? format(error), ...(stack ? { stack } : {}) });
  },
);
