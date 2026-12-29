/** How the gateway reaches a host's `hundredfold grant`: its own process for this machine, ssh for another. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gatherFacts, shq, sshRun } from "../engines/remote-stage.js";
import { LOCAL_HOST } from "./config.js";
import type { CheckReport, SyncRequest, SyncResponse } from "./types.js";

export interface HostCall {
  sync(host: string, request: SyncRequest): Promise<SyncResponse>;
  check(host: string): Promise<CheckReport>;
  cancel(host: string, id: string): Promise<void>;
}

export const HOST_CALL_TIMEOUT_MS = 20_000;

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface HostCallOptions {
  cliEntry?: string;
  timeoutMs?: number;
  ssh?: typeof sshRun;
  facts?: typeof gatherFacts;
}

function cliEntry(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, "../../bin/hundredfold.js"), path.resolve(here, "../../dist/bin/hundredfold.js")];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

function runLocal(args: string[], stdin: string, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    // Settled on the timer too: something the command started may hold the pipes, and `close` waits for it.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      done(null);
    }, timeoutMs);
    child.stdout.setEncoding("utf-8").on("data", (data) => { stdout += String(data); });
    child.stderr.setEncoding("utf-8").on("data", (data) => { stderr += String(data); });
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    child.on("error", (error) => {
      stderr += error.message;
      done(null);
    });
    child.on("close", done);
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

/** The remote host runs this gateway's build, which `gatherFacts` checks and finds for us. It never wakes a host. */
async function runRemote(host: string, words: string[], stdin: string, options: Required<HostCallOptions>): Promise<Ran> {
  const facts = await options.facts(host, options.timeoutMs);
  const cli = path.posix.join(facts.entryDir, "../../bin/hundredfold.js");
  const command = [facts.nodeBin, cli, ...words].map(shq).join(" ");
  return options.ssh(host, [command], { stdin, timeoutMs: options.timeoutMs });
}

/** Why a call gave no answer: the last thing it said, or how it ended. */
function failure(ran: Ran, timeoutMs: number): Error {
  if (ran.code === null) return new Error(ran.stderr.trim() || `no answer within ${timeoutMs / 1000} seconds`);
  return new Error(ran.stderr.trim().split("\n").at(-1) || `exit ${ran.code}`);
}

function parsed<T>(ran: Ran, shaped: (value: Record<string, unknown>) => boolean, timeoutMs: number): T {
  let value: unknown;
  try {
    value = JSON.parse(ran.stdout);
  } catch {
    throw ran.code === 0 ? new Error("the reply was not JSON") : failure(ran, timeoutMs);
  }
  if (typeof value !== "object" || value === null || !shaped(value as Record<string, unknown>)) throw new Error("the reply was not understood");
  return value as T;
}

const isSyncReply = (value: Record<string, unknown>): boolean =>
  value.version === 1 && Array.isArray(value.grants) && typeof value.cursor === "string" && typeof value.load === "object";

export function createHostCall(given: HostCallOptions = {}): HostCall {
  const options: Required<HostCallOptions> = {
    cliEntry: cliEntry(), timeoutMs: HOST_CALL_TIMEOUT_MS, ssh: sshRun, facts: gatherFacts, ...given,
  };
  const grant = (host: string, args: string[], stdin = ""): Promise<Ran> => (host === LOCAL_HOST
    ? runLocal([options.cliEntry, "grant", ...args], stdin, options.timeoutMs)
    : runRemote(host, ["grant", ...args], stdin, options));
  return {
    sync: async (host, request) => parsed<SyncResponse>(await grant(host, ["sync"], JSON.stringify(request)), isSyncReply, options.timeoutMs),
    // A check that finds something missing may exit non-zero: its report is what counts.
    check: async (host) => parsed<CheckReport>(await grant(host, ["check", "--json"]), (value) => Array.isArray(value.items), options.timeoutMs),
    cancel: async (host, id) => {
      const ran = await grant(host, ["cancel", id]);
      if (ran.code !== 0) throw failure(ran, options.timeoutMs);
    },
  };
}
