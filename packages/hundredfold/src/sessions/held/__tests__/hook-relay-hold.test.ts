import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAMES } from "../../../shared/codename.js";
import { readHostAsset } from "../../../shared/host-assets.js";

/**
 * The hook a held session's message waits on. With `--hold` any way of not getting the gateway's yes refuses the
 * message (exit 2); with any other failure the engine would send it anyway, which is what the relay does otherwise.
 */

const RELAY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "assets", "hook-relay.mjs");
const HOME_VAR = `${NAMES.codename.toUpperCase()}_HOME`;

let dir: string;
let server: http.Server | undefined;
let reply: { status: number; delayMs?: number };
let lastBody = "";

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-hold-"));
  fs.writeFileSync(path.join(dir, "relay.mjs"), readHostAsset(RELAY));
  reply = { status: 200 };
  server = http.createServer((req, res) => {
    lastBody = "";
    req.on("data", (chunk) => { lastBody += chunk; });
    req.on("end", () => setTimeout(() => {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(reply.status === 451 ? "the tools did not come" : JSON.stringify({ message: "ok" }));
    }, reply.delayMs ?? 0));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  fs.writeFileSync(path.join(dir, "gateway.json"), JSON.stringify({ port, secret: "s3cret" }));
});

afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

function runRelay(args: string[], stdin = JSON.stringify({ hook_event_name: "UserPromptSubmit" }), extraEnv: Record<string, string> = {}): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [path.join(dir, "relay.mjs"), "sess-1", ...args], { env: { PATH: process.env.PATH, [HOME_VAR]: dir, ...extraEnv } }, (err, _stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr });
    });
    child.stdin!.end(stdin);
  });
}

describe("the relay of the hook a held session's message waits on", () => {
  it("lets the message go when the gateway says yes", async () => {
    expect((await runRelay(["--hold"])).code).toBe(0);
  });

  it("refuses the message when the gateway says the tools did not come", async () => {
    reply = { status: 451 };
    const result = await runRelay(["--hold"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("the tools did not come");
  });

  it("refuses the message when the gateway answers with anything but yes", async () => {
    reply = { status: 500 };
    expect((await runRelay(["--hold"])).code).toBe(2);
  });

  it("refuses the message when the gateway cannot be reached, or its file cannot be read", async () => {
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;
    expect((await runRelay(["--hold"])).code).toBe(2);
    fs.rmSync(path.join(dir, "gateway.json"));
    expect((await runRelay(["--hold"])).code).toBe(2);
  });

  it("refuses a hook it cannot read", async () => {
    expect((await runRelay(["--hold"], "not json")).code).toBe(2);
  });

  it("lets a message go in the same failures when the session is not held", async () => {
    await new Promise((resolve) => server!.close(resolve));
    server = undefined;
    expect((await runRelay([])).code).toBe(0);
    fs.rmSync(path.join(dir, "gateway.json"));
    expect((await runRelay([])).code).toBe(0);
  });
});

describe("which process a hook says it is from", () => {
  it("is said on every hook of a held process, so that the gateway can tell it from an earlier one", async () => {
    await runRelay([], JSON.stringify({ hook_event_name: "Stop" }), { [`${NAMES.codename.toUpperCase()}_HELD_PROCESS`]: "process-token" });
    expect(JSON.parse(lastBody).heldProcess).toBe("process-token");
  });

  it("is left out of a hook of any other session", async () => {
    await runRelay([], JSON.stringify({ hook_event_name: "Stop" }));
    expect(JSON.parse(lastBody)).not.toHaveProperty("heldProcess");
  });
});
