import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildSandboxChildEnv } from "../../shared/sandbox-env.js";

/**
 * `hundredfold create` as its own process (the built CLI). Whether the wait for the new gateway keeps
 * Node alive shows only there: in this process, or in a gateway, something else always does.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../../dist/bin/hundredfold.js");

/** Stands in for the two commands `create` runs, so no gateway boots, and hides any real Tailscale from it. */
const PRELOAD = `import fs from "node:fs";
import path from "node:path";
const home = process.env.HUNDREDFOLD_HOME;
if (process.argv[2] === "setup") {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\\n  port: 7777\\n");
  process.exit(0);
}
if (process.argv[2] === "start") {
  fs.writeFileSync(process.env.TEST_STARTED_FILE, "");
  process.exit(0);
}
process.env.PATH = "";
const speed = Number(process.env.TEST_CLOCK_SPEED);
const now = Date.now;
const origin = now();
Date.now = () => origin + (now() - origin) * speed;
`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function create(clockSpeed: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-create-process-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const preload = path.join(root, "preload.mjs");
  fs.writeFileSync(preload, PRELOAD);
  const startedFile = path.join(root, "started");
  const port = await freePort();
  const child = spawn(process.execPath, [CLI, "create", "demo", "--port", String(port)], {
    env: {
      ...buildSandboxChildEnv({ home: path.join(root, ".hundredfold") }),
      HOME: root,
      USERPROFILE: root,
      HUNDREDFOLD_INSTANCES_REGISTRY: path.join(root, "instances.json"),
      NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
      TEST_STARTED_FILE: startedFile,
      TEST_CLOCK_SPEED: String(clockSpeed),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  cleanups.push(() => child.kill("SIGKILL"));
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  const exited = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
  return { port, root, startedFile, exited, running: () => child.exitCode === null };
}

describe("hundredfold create (real process)", () => {
  it("waits for a gateway that is not listening yet, reports it and exits 0", async () => {
    const run = await create(1);
    while (run.running() && !fs.existsSync(run.startedFile)) await delay(20);
    // Several attempts are refused before the gateway listens.
    await delay(700);
    const gateway = http.createServer((_request, response) => response.end("{}"));
    await new Promise<void>((resolve) => gateway.listen(run.port, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => { gateway.close(resolve); gateway.closeAllConnections(); }));

    const { code, output } = await run.exited;
    expect(output).toContain('Workspace "Demo" created and started.');
    expect(output).toContain(path.join(run.root, ".hundredfold-demo"));
    expect(output).toContain(String(run.port));
    expect(code).toBe(0);
  }, 30_000);

  it("reports a gateway that never answers and exits 1", async () => {
    const run = await create(20);
    const { code, output } = await run.exited;
    expect(output).toContain(`Workspace was created but did not become healthy on port ${run.port}`);
    expect(code).toBe(1);
  }, 30_000);
});
