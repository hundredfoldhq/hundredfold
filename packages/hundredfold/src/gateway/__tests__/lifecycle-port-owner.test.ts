import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as procPortOwner from "../proc-port-owner.js";
import { lookupPidOnPort } from "../lifecycle.js";

vi.mock("../proc-port-owner.js", { spy: true });

describe.skipIf(process.platform !== "linux")("lookupPidOnPort on Linux", () => {
  let server: net.Server;
  let port: number;
  let bin: string;

  beforeEach(async () => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-port-owner-"));
    vi.stubEnv("PATH", bin); // no lsof and no ps
    server = net.createServer();
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    port = (server.address() as net.AddressInfo).port;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    server.close();
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it("finds the owner without lsof, and nobody once the port is free", async () => {
    expect(lookupPidOnPort(port)).toEqual({ status: "found", pid: process.pid });
    await new Promise((resolve) => { server.close(resolve); });
    expect(lookupPidOnPort(port)).toEqual({ status: "none" });
  });

  it("finds the owner where lsof ignores its flags and exits 0, as on Alpine", () => {
    fs.writeFileSync(path.join(bin, "lsof"), "#!/bin/sh\necho '1\t/bin/busybox\t0\t/dev/null'\n", { mode: 0o755 });
    expect(lookupPidOnPort(port)).toEqual({ status: "found", pid: process.pid });
  });

  it("does not call the port free when the listener's owner cannot be read", () => {
    vi.mocked(procPortOwner.pidsHoldingSockets).mockReturnValue([]);
    expect(lookupPidOnPort(port)).toEqual({ status: "unknown" });
  });
});
