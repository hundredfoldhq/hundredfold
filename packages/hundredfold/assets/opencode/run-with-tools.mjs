#!/usr/bin/env node
/**
 * One OpenCode 2 `run` turn with the company tools in its first model request
 * (started by Hundredfold in place of `opencode run`; see
 * docs/internals/engines-opencode.md, "MCP tools in `run` mode").
 *
 *   node run-with-tools.mjs <servers JSON> <opencode> run ... --standalone ...
 *
 * OpenCode 2 connects MCP servers in the background and builds each model
 * request from the tools registered by then. `run --standalone` starts its own
 * server and sends the prompt at once, and a plugin cannot hold it back: once
 * cached, a plugin's setup runs before the MCP servers are even registered. So
 * this starts the private server itself, waits until the named servers have
 * connected for the folder the turn works in (a resumed session keeps its own),
 * and runs the same command against it (`--server`). Stdin, stdout
 * and the exit code are the run's own. A server that will not start leaves the
 * command as it was.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer } from "node:net";

/** The longest a turn waits for its server and that server's MCP servers. */
const TIMEOUT_MS = Number(process.env.HUNDREDFOLD_OPENCODE_MCP_TIMEOUT_MS) || 30_000;
/** A name opencode does not list this long after its first answer is not one it is going to connect: a list starts out empty, for 5 s on a busy machine. */
const UNLISTED_MS = 15_000;
/** The same for a folder it refuses to list: it is gone, and the run will say so. */
const REFUSED_MS = 5_000;
/** One server can lose to another: starting together in a new home, they race to create its database. */
const SERVER_ATTEMPTS = 3;
const RETRY_MS = 1_000;
/** `connected` comes a moment before the tools are registered (as in server mode). */
const SETTLE_MS = 1_000;
const POLL_MS = 100;
const STOP_GRACE_MS = 3_000;

const [servers, bin, ...args] = process.argv.slice(2);
const names = JSON.parse(servers);
const children = new Set();
let stopping;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(commandArgs, options) {
  const child = spawn(bin, commandArgs, options);
  children.add(child);
  child.exited = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: 127, error }));
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
  void child.exited.then(() => children.delete(child));
  return child;
}

async function stop(child) {
  if (!children.has(child)) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
  await child.exited;
  clearTimeout(timer);
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    stopping = signal;
    void Promise.all([...children].map(stop)).then(() => process.exit(1));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** The server's answer to a GET, unwrapped; `{ refused }` for a 4xx, and undefined while it does not answer, which a 5xx says too (503 while it boots). */
async function get(url, authorization, route) {
  try {
    const response = await fetch(`${url}${route}`, { headers: { authorization }, signal: AbortSignal.timeout(2_000) });
    if (response.status >= 500) return undefined;
    if (!response.ok) return { refused: true };
    const body = await response.json();
    return { data: body?.data ?? body };
  } catch {
    return undefined;
  }
}

/**
 * The folder `run` takes, `PWD` before the process's. Without symlinks or a
 * trailing slash, as `run` names it: early 2.x connects MCP servers for each
 * spelling of a folder separately. One that is gone stays as it is written.
 */
function ownDirectory() {
  const named = process.env.PWD ?? process.cwd();
  try {
    return realpathSync(named);
  } catch {
    return named;
  }
}

/** The folder the turn will work in, which MCP servers are connected for: a resumed session's own, else the one `run` takes. */
async function turnDirectory(url, authorization) {
  const own = ownDirectory();
  const flag = args.indexOf("-s");
  if (flag < 0) return own;
  const answer = await get(url, authorization, `/api/session/${encodeURIComponent(args[flag + 1])}`);
  return answer && (answer.data?.location?.directory ?? own);
}

/** The servers opencode lists for `directory`, by name, and how long to wait for one it does not; undefined while it does not answer. */
async function mcpServers(url, authorization, directory) {
  const answer = await get(url, authorization, `/api/mcp?location%5Bdirectory%5D=${encodeURIComponent(directory)}`);
  if (!answer) return undefined;
  const status = new Map(Array.isArray(answer.data) ? answer.data.map((server) => [server.name, server.status?.status]) : []);
  return { status, unlistedMs: answer.refused ? REFUSED_MS : UNLISTED_MS };
}

/** Whether the server answered, having waited for its MCP servers as far as the bounds allow. */
async function ready(server, url, authorization) {
  const started = Date.now();
  let answeredAt;
  let directory;
  while (Date.now() - started < TIMEOUT_MS && children.has(server) && !stopping) {
    directory ??= await turnDirectory(url, authorization);
    const listed = directory && (await mcpServers(url, authorization, directory));
    if (listed) {
      const { status, unlistedMs } = listed;
      answeredAt ??= Date.now();
      const unlisted = Date.now() - answeredAt < unlistedMs && names.some((name) => !status.has(name));
      if (!unlisted && !names.some((name) => status.get(name) === "pending")) {
        if (names.some((name) => status.get(name) === "connected")) await sleep(SETTLE_MS);
        return true;
      }
    }
    await sleep(POLL_MS);
  }
  return answeredAt !== undefined && children.has(server);
}

/** The command on a server of its own that is ready for it; undefined when there is no such server. One that exits by itself is started again. */
async function onReadyServer(attempt = 1) {
  const port = await freePort();
  const password = randomBytes(24).toString("hex");
  const env = { ...process.env, OPENCODE_SERVER_PASSWORD: password };
  delete env.OPENCODE_SERVER_USERNAME;
  const server = start(["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout?.resume();
  server.stderr?.resume();
  const url = `http://127.0.0.1:${port}`;
  if (!(await ready(server, url, `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`))) {
    const exited = !children.has(server);
    await stop(server);
    if (!exited || attempt === SERVER_ATTEMPTS) return undefined;
    await sleep(RETRY_MS);
    return stopping ? undefined : onReadyServer(attempt + 1);
  }
  return { server, env, args: args.flatMap((arg) => (arg === "--standalone" ? ["--server", url] : [arg])) };
}

const held = await onReadyServer().catch((error) => {
  console.error(`hundredfold: ${error instanceof Error ? error.message : String(error)}`);
  return undefined;
});
if (stopping) await new Promise(() => {});
if (!held) console.error("hundredfold: no opencode server to wait on; this turn's first request may carry no MCP tools");
const run = start(held?.args ?? args, { env: held?.env ?? process.env, stdio: "inherit" });
const outcome = await run.exited;
if (held) await stop(held.server);
if (outcome.error) console.error(outcome.error.message);
process.exitCode = outcome.code ?? 1;
