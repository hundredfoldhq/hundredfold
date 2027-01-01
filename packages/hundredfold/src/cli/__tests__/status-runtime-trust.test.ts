import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startListeningGateway, startStandInGateway, stopStandIns } from "../../gateway/__tests__/helpers/stand-in-gateway.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-status-runtime-trust-"));
const previousHundredfoldHome = process.env.HUNDREDFOLD_HOME;
process.env.HUNDREDFOLD_HOME = home;

const { runStatus } = await import("../status.js");

const server = net.createServer();
let durablePort = 0;

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      durablePort = typeof address === "object" && address ? address.port : 0;
      resolve();
    });
  });
  fs.writeFileSync(path.join(home, "config.yaml"), `gateway:\n  host: 127.0.0.1\n  port: ${durablePort}\n`);
  // Status intentionally does not trust gateway.json's pid. Seed the
  // authoritative process record so this routing test does not depend on an
  // unrelated listener already occupying its overridden port.
  const pid = await startStandInGateway(home);
  fs.writeFileSync(path.join(home, "gateway.pid"), `${pid}\n`);
  fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({
    port: 65527,
    host: "127.0.0.1",
    pid,
    secret: "stale",
    token: "stale-status-token",
  }));
});

afterAll(async () => {
  await stopStandIns();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
  if (previousHundredfoldHome === undefined) delete process.env.HUNDREDFOLD_HOME;
  else process.env.HUNDREDFOLD_HOME = previousHundredfoldHome;
  vi.unstubAllGlobals();
});

describe("status runtime endpoint trust", () => {
  it("applies HUNDREDFOLD_HOST/HUNDREDFOLD_PORT over durable config without trusting runtime routing", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ sessions: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const previousHost = process.env.HUNDREDFOLD_HOST;
    const previousPort = process.env.HUNDREDFOLD_PORT;
    process.env.HUNDREDFOLD_HOST = "::1";
    process.env.HUNDREDFOLD_PORT = "8892";

    try {
      await runStatus();

      expect(fetchMock).toHaveBeenCalledWith(
        "http://[::1]:8892/api/status",
        expect.any(Object),
      );
    } finally {
      if (previousHost === undefined) delete process.env.HUNDREDFOLD_HOST;
      else process.env.HUNDREDFOLD_HOST = previousHost;
      if (previousPort === undefined) delete process.env.HUNDREDFOLD_PORT;
      else process.env.HUNDREDFOLD_PORT = previousPort;
    }
  });

  it("asks a gateway on the port its record gives once it is seen to listen there", async () => {
    const gateway = await startListeningGateway("foreground");
    fs.rmSync(path.join(home, "gateway.pid"));
    fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ port: gateway.port, host: "127.0.0.1", pid: gateway.pid, secret: "s" }));
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await runStatus();

    expect(log).toHaveBeenCalledWith("Gateway: running");
    expect(fetchMock).toHaveBeenCalledWith(`http://127.0.0.1:${gateway.port}/api/status`, expect.any(Object));
  }, 30_000);
});
