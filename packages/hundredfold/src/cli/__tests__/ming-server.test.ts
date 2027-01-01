import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const python = vi.hoisted(() => ({ command: "" }));
vi.mock("../../voice/sidecar/bootstrap.js", () => ({ findPython: () => ({ command: python.command, version: "3.12.0" }) }));

import { runMingServer } from "../ming-server.js";

/** A stand-in for Python that runs `script` in place of the server. */
let dir: string;
const run = (script: string) => {
  python.command = path.join(dir, "python");
  fs.writeFileSync(python.command, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return runMingServer({ host: "127.0.0.1", port: "0", dir });
};

describe.skipIf(process.platform === "win32")("the exit code of hundredfold ming-server", () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ming-server-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is the server's own", async () => {
    expect(await run("exit 3")).toBe(3);
  });

  it("is a failure when the server is killed", async () => {
    expect(await run("kill -KILL $$")).toBe(137);
    expect(await run("kill -TERM $$")).toBe(143);
  });

  it("is a success when a service manager stops it", async () => {
    const ready = path.join(dir, "ready");
    const exit = run(`touch '${ready}'\nexec sleep 30`);
    await vi.waitFor(() => expect(fs.existsSync(ready)).toBe(true), 5000);
    process.emit("SIGTERM");
    expect(await exit).toBe(0);
  });
});
