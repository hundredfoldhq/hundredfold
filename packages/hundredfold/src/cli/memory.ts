/**
 * `hundredfold memory adopt` and `memory reindex`, the operator's (specs/017-memory-stores/contracts/memory-api.md,
 * "Operator"). The gateway's bearer token will not do: a command signs in as `hundredfold pair` does, with a pairing
 * challenge that proves it controls the instance home, and ends that sign-in however it ends. Nothing it prints quotes
 * the file.
 */
import fs from "node:fs";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { gatewayHttpBase, gatewayRuntimeInfo, requestPairingCode } from "./pair.js";

const BATCH = 500;
/** The longest a row's own fields can be on the wire. A longer row is no entry, and must not cost its batch. */
const MAX_ROW_BYTES = 32 * 1024;
const REQUEST_TIMEOUT_MS = 120_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const FIELDS = [
  "id", "text", "kind", "writer", "sessionId", "createdAt", "strength", "recallCount", "lastRecalledAt", "archived", "archivedAt", "suggest",
] as const;

export interface MemoryCliDeps {
  home?: string;
  port?: number;
  host?: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  error?: (line: string) => void;
}

type Post = <T>(path: string, body: unknown) => Promise<T>;

interface Gateway {
  base: string;
  fetchImpl: typeof fetch;
}

function gatewayOf(deps: MemoryCliDeps, env: NodeJS.ProcessEnv = process.env): Gateway & { port: number; host?: string; home: string } {
  if ((deps.env ?? env).HUNDREDFOLD_SESSION_ID) {
    throw new Error("This command is for the operator. Run it from your own terminal, not from inside a session.");
  }
  const home = deps.home ?? HUNDREDFOLD_HOME;
  const info = deps.port === undefined ? gatewayRuntimeInfo() : { port: deps.port, host: deps.host };
  if (!info) throw new Error("Gateway location could not be determined. Run \"hundredfold setup\" first.");
  return { base: gatewayHttpBase(info.port, info.host), port: info.port, host: info.host, home, fetchImpl: deps.fetchImpl ?? fetch };
}

async function send(gateway: Gateway, path: string, init: { cookie?: string; body: unknown; signal?: AbortSignal }): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return gateway.fetchImpl(`${gateway.base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(init.cookie ? { cookie: init.cookie } : {}) },
    body: JSON.stringify(init.body),
    signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
  });
}

async function answerOf<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null) as { error?: unknown } | null;
  if (!res.ok) throw new Error(typeof body?.error === "string" ? body.error : `The gateway answered ${res.status}`);
  return body as T;
}

/** The cookies a pairing answered with, as a request sends them back. The ones it clears are left out. */
const cookieOf = (res: Response): string =>
  res.headers.getSetCookie().map((line) => line.split(";", 1)[0]!).filter((pair) => !pair.endsWith("=")).join("; ");

/**
 * A signal stops the sign-in while nothing has been made of it. The last request makes the sign-in, so it is left to
 * answer: what it made has to be ended.
 */
async function signIn(gateway: ReturnType<typeof gatewayOf>, stop: AbortSignal): Promise<string> {
  const stoppable: typeof fetch = (url, init) =>
    gateway.fetchImpl(url, { ...init, signal: AbortSignal.any([stop, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
  const { code } = await requestPairingCode({ port: gateway.port, host: gateway.host, hundredfoldHome: gateway.home, fetchImpl: stoppable });
  const res = await send(gateway, "/api/auth/pair", { body: { code } });
  await answerOf(res);
  return cookieOf(res);
}

const MEMORY_OFF = "Memory is not on at this gateway. Check the memory block in config.yaml, and the gateway's log for why.";

class Interrupted extends Error {}

/**
 * Run as the operator, signed in for exactly as long as it takes. A signal stops the request in flight and no more: the
 * sign-in is ended first, whatever stopped the run.
 */
async function asOperator(deps: MemoryCliDeps, run: (post: Post) => Promise<void>): Promise<void> {
  const gateway = gatewayOf(deps);
  const stop = new AbortController();
  const onSignal = (): void => stop.abort();
  for (const signal of SIGNALS) process.on(signal, onSignal);
  let cookie: string | undefined;
  try {
    cookie = await signIn(gateway, stop.signal);
    stop.signal.throwIfAborted();
    await run(async <T>(path: string, body: unknown) => {
      const res = await send(gateway, path, { cookie, body, signal: stop.signal });
      // The memory routes are not there at all while memory is off.
      if (res.status === 404) throw new Error(MEMORY_OFF);
      return answerOf<T>(res);
    });
    stop.signal.throwIfAborted();
  } catch (error) {
    throw stop.signal.aborted ? new Interrupted("Interrupted.") : error;
  } finally {
    if (cookie !== undefined) {
      await send(gateway, "/api/auth/logout", { cookie, body: {} }).then(answerOf).catch(() => {
        (deps.error ?? console.error)("The sign-in this command made could not be ended. Remove it with \"hundredfold unpair\".");
      });
    }
    for (const signal of SIGNALS) process.removeListener(signal, onSignal);
  }
}

async function reported(deps: MemoryCliDeps, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    (deps.error ?? console.error)(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof Interrupted ? 130 : 1;
  }
}

interface Rejected {
  line: number;
  reason: string;
}

interface Tally {
  adopted: number;
  skipped: number;
  fading: number;
  rejected: Rejected[];
}

type Line = { line: number; row: Record<string, unknown> } | Rejected;

/** A line of the file as it is sent, or why it cannot be. Only the fields the gateway takes are sent. */
function parseLine(text: string, line: number): Line {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { line, reason: "not valid JSON" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { line, reason: "not a JSON object" };
  const source = value as Record<string, unknown>;
  const row = Object.fromEntries(FIELDS.filter((field) => source[field] !== undefined).map((field) => [field, source[field]]));
  return Buffer.byteLength(JSON.stringify(row)) > MAX_ROW_BYTES ? { line, reason: "too long to be an entry" } : { line, row };
}

/**
 * The file cut at line feeds and nothing else: U+2028 and U+2029 are written raw inside a JSON string, and are part of
 * the text there.
 */
async function* rawLines(file: string): AsyncGenerator<string> {
  let held: string[] = [];
  for await (const chunk of fs.createReadStream(file, "utf-8") as AsyncIterable<string>) {
    const [first, ...rest] = chunk.split("\n");
    held.push(first!);
    if (rest.length === 0) continue;
    yield held.join("");
    held = [rest.pop()!];
    yield* rest;
  }
  yield held.join("");
}

async function* linesOf(file: string): AsyncGenerator<Line> {
  let number = 0;
  for await (const raw of rawLines(file)) {
    number += 1;
    const text = (number === 1 ? raw.replace(/^\uFEFF/, "") : raw).trim();
    if (text !== "") yield parseLine(text, number);
  }
}

export interface AdoptOptions {
  namespace: string;
  store?: string;
  dryRun?: boolean;
}

interface Batch {
  lines: number[];
  rows: Array<Record<string, unknown>>;
}

async function sendBatch(post: Post, options: AdoptOptions, batch: Batch, tally: Tally): Promise<void> {
  if (batch.rows.length === 0) return;
  const answer = await post<Tally>("/api/memory/adopt", {
    store: options.store ?? "company", namespace: options.namespace, dryRun: options.dryRun === true, entries: batch.rows,
  });
  tally.adopted += answer.adopted;
  tally.skipped += answer.skipped;
  tally.fading += answer.fading;
  // The gateway counts within the request; the file's line is what helps.
  tally.rejected.push(...answer.rejected.map(({ line, reason }) => ({ line: batch.lines[line - 1]!, reason })));
  batch.lines = [];
  batch.rows = [];
}

async function adoptFile(post: Post, file: string, options: AdoptOptions, tally: Tally): Promise<void> {
  const batch: Batch = { lines: [], rows: [] };
  for await (const line of linesOf(file)) {
    if ("reason" in line) {
      tally.rejected.push(line);
      continue;
    }
    batch.lines.push(line.line);
    batch.rows.push(line.row);
    if (batch.rows.length === BATCH) await sendBatch(post, options, batch, tally);
  }
  await sendBatch(post, options, batch, tally);
}

function report(deps: MemoryCliDeps, options: AdoptOptions, tally: Tally): void {
  const log = deps.log ?? console.log;
  const { adopted, skipped, fading, rejected } = tally;
  log(options.dryRun
    ? `Dry run, nothing changed. Would adopt ${adopted}, skip ${skipped} and reject ${rejected.length}.`
    : `Adopted ${adopted}, skipped ${skipped}, rejected ${rejected.length}.`);
  if (fading > 0) log(`${fading} of them have faded so far that the next daily sweep archives them.`);
  for (const { line, reason } of [...rejected].sort((a, b) => a.line - b.line)) log(`  line ${line}: ${reason}`);
}

export async function runMemoryAdopt(file: string, options: AdoptOptions, deps: MemoryCliDeps = {}): Promise<void> {
  await reported(deps, async () => {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error("There is no such file.");
    const tally: Tally = { adopted: 0, skipped: 0, fading: 0, rejected: [] };
    try {
      await asOperator(deps, (post) => adoptFile(post, file, options, tally));
    } catch (error) {
      // Only once the gateway has taken some of the file is there anything to report before the reason.
      if (tally.adopted + tally.skipped > 0) {
        report(deps, options, tally);
        if (!options.dryRun) (deps.error ?? console.error)("Not finished. Run it again: what was adopted is skipped.");
      }
      throw error;
    }
    report(deps, options, tally);
    if (tally.rejected.length > 0) process.exitCode = 1;
  });
}

export async function runMemoryReindex(options: { store?: string } = {}, deps: MemoryCliDeps = {}): Promise<void> {
  await reported(deps, () => asOperator(deps, async (post) => {
    const { stores, queued } = await post<{ stores: number; queued: number }>(
      "/api/memory/reindex", options.store === undefined ? {} : { store: options.store });
    const log = deps.log ?? console.log;
    log(`Queued ${queued} ${queued === 1 ? "entry" : "entries"} in ${stores} ${stores === 1 ? "store" : "stores"} to be indexed again.`);
    // Said whether or not there are any, so that it says nothing of them.
    if (options.store === undefined) log("Stores you cannot read are reindexed too and are not counted.");
  }));
}
