import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** A fake opencode server must not outlive the test run that started it: the pool spawns it detached. */

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const IDLE = "setInterval(() => {}, 1000)";

const started: number[] = [];

afterEach(() => {
  for (const pid of started.splice(0)) {
    try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
  }
});

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until(cond: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const listening = (port: number) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);

function node(script: string, args: string[] = []): ChildProcess {
  const child = spawn(process.execPath, ["-e", script, ...args], { stdio: ["ignore", "pipe", "ignore"] });
  started.push(child.pid!);
  return child;
}

describe.each(["fake-opencode.mjs", "fake-opencode-v2.mjs"])("%s serve", { timeout: 60_000 }, (fixture) => {
  const serve = (port: number) => [path.join(FIXTURES, fixture), "serve", "--port", String(port), "--hostname", "127.0.0.1"];

  // Windows keeps the dead parent's id on the child, so only the owner pid applies there.
  it.skipIf(process.platform === "win32")("exits when the process that spawned it is killed", async () => {
    const port = await freePort();
    const env = { ...process.env };
    delete env.HUNDREDFOLD_TEST_OWNER_PID;
    const parent = spawn(process.execPath, ["-e", `
      const child = require("node:child_process").spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: "ignore" });
      console.log(child.pid);
      ${IDLE};
    `, ...serve(port)], { env, stdio: ["ignore", "pipe", "ignore"] });
    started.push(parent.pid!);
    const pid = await new Promise<number>((resolve) => parent.stdout!.once("data", (d) => resolve(Number(d))));
    started.push(pid);
    await until(() => listening(port));

    parent.kill("SIGKILL");

    await until(() => !alive(pid));
  });

  it("exits when the run that owns it is gone, though its parent lives on", async () => {
    const port = await freePort();
    const owner = node(IDLE);
    const server = spawn(process.execPath, serve(port), {
      env: { ...process.env, HUNDREDFOLD_TEST_OWNER_PID: String(owner.pid) },
      detached: true,
      stdio: "ignore",
    });
    started.push(server.pid!);
    await until(() => listening(port));

    owner.kill("SIGKILL");

    await until(() => server.exitCode !== null);
    expect(server.exitCode).toBe(0);
  });
});
