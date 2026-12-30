import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localOpencodeLaunch } from "../opencode-launch.js";
import { cleanupOpencodeSessionConfig } from "../opencode-mcp.js";
import { runLauncherSource, throughRunLauncher } from "../opencode-run-launcher.js";

/**
 * The script a 2.x `run` turn is started through (assets/opencode/run-with-tools.mjs),
 * against a stand-in opencode, and which turns are started through it. Against the
 * real binary it is covered in opencode-v2-e2e.test.ts.
 */

const resolvedMcp = { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } };

describe("which turns go through the run launcher", () => {
  const launch = (api: 1 | 2, extra: Record<string, unknown> = {}) => {
    const plan = localOpencodeLaunch({ prompt: "hi", cwd: process.cwd(), resolvedMcp, ...extra }, "run-launcher", { disableFff: true, api });
    cleanupOpencodeSessionConfig(plan.configHandle);
    return plan;
  };

  it.skipIf(process.platform === "win32")("is a 2.x turn with MCP servers, named to the script", () => {
    const plan = launch(2);
    expect(plan.bin).toBe(process.execPath);
    expect(plan.args.slice(0, 2)).toEqual([runLauncherSource(), JSON.stringify(["hundredfold"])]);
    expect(plan.args.slice(3)).toEqual(expect.arrayContaining(["run", "--standalone"]));
    expect(fs.existsSync(runLauncherSource())).toBe(true);
  });

  it("works in the session's folder on 2.x, whatever folder the gateway was started in", () => {
    expect(launch(2).env.PWD).toBe(process.cwd());
    expect(launch(2, { cwd: os.tmpdir() }).env.PWD).toBe(os.tmpdir());
  });

  it("is not a 1.x turn, which waits by itself, one with no MCP server, or one whose operator chose the server", () => {
    expect(launch(1).args[0]).toBe("run");
    expect(launch(2, { resolvedMcp: undefined }).args[0]).toBe("run");
    expect(launch(2, { cliFlags: ["--no-standalone"] }).args[0]).toBe("run");
    const own = { bin: "opencode", args: ["run", "--standalone", "--server", "http://x"] };
    expect(throughRunLauncher(own, { node: "node", script: "s", servers: ["a"] })).toBe(own);
  });
});

/**
 * A stand-in opencode. `serve` answers `/api/mcp`, `pending` for MCP_AFTER_MS; `run` reports how it was run.
 * As the real one boots: BOOTS_FOR_MS of 503 from the first request, and a list that is empty for LISTED_AFTER_MS from its first answer.
 */
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const [command, ...rest] = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + "\\n");
if (command === "serve") {
  if (process.env.SERVE_FAILS) process.exit(1);
  if (process.env.SERVE_FAILS_ONCE && !fs.existsSync(process.env.FAKE_LOG)) { log({ serveFailed: true }); process.exit(1); }
  const started = Date.now();
  process.on("SIGTERM", () => { log({ serveStopped: true }); process.exit(0); });
  let asked, listed;
  const server = http.createServer((req, res) => {
    const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
    if (req.headers.authorization !== auth) { res.writeHead(401); return res.end(); }
    asked ??= Date.now();
    if (Date.now() - asked < Number(process.env.BOOTS_FOR_MS || 0)) { res.writeHead(503); return res.end(JSON.stringify({ code: "service_starting" })); }
    const connected = Date.now() - started >= Number(process.env.MCP_AFTER_MS);
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/api/session/ses_old") return res.end(JSON.stringify({ data: { location: { directory: "/made/here" } } }));
    if (process.env.MCP_REFUSED) { res.writeHead(400); return res.end("{}"); }
    listed ??= Date.now();
    if (Date.now() - listed < Number(process.env.LISTED_AFTER_MS || 0)) return res.end(JSON.stringify({ data: [] }));
    if (connected) log({ answeredConnected: url.searchParams.get("location[directory]") });
    res.end(JSON.stringify({ data: [{ name: "hundredfold", status: { status: connected ? "connected" : "pending" } }] }));
  });
  setTimeout(() => server.listen(Number(rest[rest.indexOf("--port") + 1]), "127.0.0.1"), Number(process.env.LISTENS_AFTER_MS || 0));
} else {
  log({ run: rest, password: Boolean(process.env.OPENCODE_SERVER_PASSWORD), stdin: fs.readFileSync(0, "utf8") });
  console.log("the run's own output");
  if (process.env.RUN_HANGS) setInterval(() => {}, 1000);
  else process.exit(Number(process.env.RUN_EXIT || 0));
}
`;

interface Entry { run?: string[]; password?: boolean; stdin?: string; answeredConnected?: string; serveFailed?: boolean; serveStopped?: boolean }

describe.skipIf(process.platform === "win32")("run-with-tools.mjs", { timeout: 30_000 }, () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-launcher-"));
    fs.writeFileSync(path.join(dir, "opencode"), FAKE, { mode: 0o755 });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const log = (): Entry[] => (fs.existsSync(path.join(dir, "log")) ? fs.readFileSync(path.join(dir, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Entry) : []);

  function launch(env: Record<string, string>, more: string[] = []) {
    const args = [runLauncherSource(), JSON.stringify(["hundredfold"]), path.join(dir, "opencode"), "run", "--format", "json", "--standalone", "-m", "p/m", ...more];
    const proc = spawn(process.execPath, args, { cwd: dir, env: { PATH: process.env.PATH!, FAKE_LOG: path.join(dir, "log"), MCP_AFTER_MS: "0", ...env }, stdio: ["pipe", "pipe", "inherit"] });
    let stdout = "";
    proc.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    proc.stdin.end("the prompt");
    const done = new Promise<{ code: number | null; stdout: string }>((resolve) => proc.on("close", (code) => resolve({ code, stdout })));
    return { proc, done };
  }

  it("runs against a server of its own once the MCP server has connected, then stops it", async () => {
    const { code, stdout } = await launch({ MCP_AFTER_MS: "600", RUN_EXIT: "3" }).done;
    expect(code).toBe(3);
    expect(stdout).toBe("the run's own output\n");
    const entries = log();
    const at = entries.findIndex((entry) => entry.run);
    expect(entries.slice(0, at).some((entry) => entry.answeredConnected)).toBe(true);
    expect(entries[at]).toMatchObject({ run: ["--format", "json", "--server", expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), "-m", "p/m"], password: true, stdin: "the prompt" });
    expect(entries.at(-1)).toEqual({ serveStopped: true });
  });

  it("waits on the folder the turn works in: PWD, or a resumed session's own", async () => {
    await launch({ PWD: "/said/by/pwd" }).done;
    expect(log().find((entry) => entry.answeredConnected)!.answeredConnected).toBe("/said/by/pwd");
    fs.rmSync(path.join(dir, "log"));
    await launch({ PWD: "/said/by/pwd" }, ["-s", "ses_old"]).done;
    expect(log().find((entry) => entry.answeredConnected)!.answeredConnected).toBe("/made/here");
  });

  it("names the folder as `run` does, not by a symlink or with a trailing slash", async () => {
    const real = path.join(fs.realpathSync(dir), "work");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(dir, "link"));
    for (const named of [path.join(dir, "link"), `${real}/`]) {
      fs.rmSync(path.join(dir, "log"), { force: true });
      await launch({ PWD: named }).done;
      expect(log().find((entry) => entry.answeredConnected)!.answeredConnected).toBe(real);
    }
  });

  it("asks a server that is still booting again for the resumed session's folder", async () => {
    await launch({ PWD: "/said/by/pwd", BOOTS_FOR_MS: "700" }, ["-s", "ses_old"]).done;
    expect(log().find((entry) => entry.answeredConnected)!.answeredConnected).toBe("/made/here");
  });

  it("waits for a server that is slow to answer and then lists nothing at first", async () => {
    await launch({ LISTENS_AFTER_MS: "5500", LISTED_AFTER_MS: "1000" }).done;
    const entries = log();
    expect(entries.slice(0, entries.findIndex((entry) => entry.run)).some((entry) => entry.answeredConnected)).toBe(true);
  });

  it("starts its server again when that exits before it answers", async () => {
    await launch({ SERVE_FAILS_ONCE: "1" }).done;
    const entries = log();
    expect(entries[0]).toEqual({ serveFailed: true });
    expect(entries.find((entry) => entry.run)!.run).toContain("--server");
  });

  it("does not hold the turn to the bound when opencode refuses the folder", async () => {
    const started = Date.now();
    await launch({ MCP_REFUSED: "1" }).done;
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(log().find((entry) => entry.run)!.run).toContain("--server");
  });

  it("runs the command as it was when the server will not start", async () => {
    const { code } = await launch({ SERVE_FAILS: "1" }).done;
    expect(code).toBe(0);
    expect(log()).toEqual([{ run: ["--format", "json", "--standalone", "-m", "p/m"], password: false, stdin: "the prompt" }]);
  });

  it("runs on the server after the bound when an MCP server stays pending", async () => {
    await launch({ MCP_AFTER_MS: "60000", HUNDREDFOLD_OPENCODE_MCP_TIMEOUT_MS: "500" }).done;
    expect(log().find((entry) => entry.run)!.run).toContain("--server");
  });

  it("stops its server when it is killed", async () => {
    const { proc, done } = launch({ RUN_HANGS: "1" });
    while (!log().some((entry) => entry.run)) await new Promise((resolve) => setTimeout(resolve, 50));
    proc.kill("SIGTERM");
    expect((await done).code).toBe(1);
    expect(log().at(-1)).toEqual({ serveStopped: true });
  });
});
