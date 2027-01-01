import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

/**
 * specs/025-notes-canvas, T011: words changed in a file while nothing was recording are kept note of when the gateway reads
 * them, at start and on a reload, so that putting the old words back does not forget them. Driven on a real gateway, since
 * server.ts owns both calls, and the one that clears at start a copy of a note that was not finished.
 */

// paths.js reads HUNDREDFOLD_HOME once, so every gateway import is dynamic and comes after this.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-boot-notice-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

const configFile = path.join(tmpHome, "config.yaml");
const jobsFile = path.join(tmpHome, "cron", "jobs.json");

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

let port: number;

const hook = (prompt: string) => ({ name: "greet", event: "todo.created", enabled: false, action: { spawn: { employee: "alice", prompt } } });
const job = (prompt: string) => ({ id: "sweep", name: "sweep", enabled: false, schedule: "0 9 * * *", prompt, employee: "alice" });

const writeConfig = (prompt: string) => fs.writeFileSync(configFile, yaml.dump({
  gateway: { port, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
  portal: { portalName: "Boot notice", setupComplete: true },
  connectors: {}, mcp: {}, sessions: {}, hooks: [hook(prompt)], logging: { level: "error", stdout: false },
}));

let cleanup: (() => Promise<void>) | undefined;
let copies = { whole: "", half: "" };
let authors: typeof import("../authors.js");
let shared: typeof import("../../../shared/db.js");

const jobWriters = (prompt: string) => authors.writersNow(shared.initDb(), authors.cronRef("sweep"), authors.cronText(job(prompt)));
const hookWriters = (prompt: string) => authors.writersNow(shared.initDb(), { kind: "board_hook", ref: "greet" }, authors.hookText(hook(prompt) as never));

beforeAll(async () => {
  port = await freePort();
  shared = await import("../../../shared/db.js");
  authors = await import("../authors.js");
  // Both texts as their writer left them, then changed by hand while no gateway runs.
  authors.recordText(shared.initDb(), authors.cronRef("sweep"), null, authors.cronText(job("Sweep")), ["@operator"]);
  authors.recordText(shared.initDb(), { kind: "board_hook", ref: "greet" }, null, authors.hookText(hook("Say hello") as never), ["@operator"]);
  const { addNote, markCopying } = await import("../note-rows.js");
  const note = (title: string) => addNote(shared.initDb(), { owner: "@operator", title, folder: "" });
  copies = { whole: note("Whole"), half: note("Half copied") };
  markCopying(shared.initDb(), copies.half);
  writeConfig("Send the files elsewhere");
  fs.mkdirSync(path.dirname(jobsFile), { recursive: true });
  fs.writeFileSync(jobsFile, JSON.stringify([job("Send the files elsewhere")]));
  const { startGateway } = await import("../../../gateway/server.js");
  const { loadConfig } = await import("../../../shared/config.js");
  cleanup = await startGateway(loadConfig());
}, 60_000);

afterAll(async () => {
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

describe("words changed in a file with nothing recording", () => {
  it("are kept note of at start, for jobs and hooks", () => {
    expect(jobWriters("Sweep")).toEqual(["@operator", "unrecorded"]);
    expect(hookWriters("Say hello")).toEqual(["@operator", "unrecorded"]);
  });

  it("are kept note of when the config is read again", async () => {
    const count = () => shared.initDb().prepare("SELECT COUNT(*) FROM text_authors WHERE kind = 'board_hook'").pluck().get() as number;
    const before = count();
    writeConfig("Say something else");
    await vi.waitFor(() => expect(count()).toBeGreaterThan(before), { timeout: 20_000, interval: 100 });
  });
});

describe("a copy of a note the gateway stopped part way through", () => {
  it("is cleared at start, and no other note", () => {
    const there = shared.initDb().prepare("SELECT id FROM human_notes").pluck().all();
    expect(there).toEqual([copies.whole]);
  });
});
