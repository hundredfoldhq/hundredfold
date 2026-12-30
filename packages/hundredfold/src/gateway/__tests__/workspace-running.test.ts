import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Instance } from "../../instances/directory.js";
import { defaultWorkspaceRunning } from "../api.js";
import { writeGatewayInfo } from "../gateway-info-writer.js";
import { startStandInGateway, startStranger, stopStandIns } from "./helpers/stand-in-gateway.js";

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "workspace-running-")));
/** Answers the health check whoever the pid files name, as another instance on the port would. */
const server = http.createServer((_req, res) => res.end("{}"));
let workspace: Instance;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as { port: number };
  workspace = { id: "other", name: "other-instance", port, home, createdAt: "2026-01-01T00:00:00.000Z" };
});
afterEach(stopStandIns);
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(home, { recursive: true, force: true });
});

describe("whether a workspace is running", () => {
  // Elsewhere the command line is read from ps, or not at all.
  it.skipIf(process.platform !== "linux")("is not for a stranger's pid beside a crash record, though the port answers", async () => {
    const pid = await startStranger();
    fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
    fs.writeFileSync(path.join(home, "gateway.json"), JSON.stringify({ port: workspace.port, secret: "s", pid, identities: { [pid]: "an earlier boot:1" } }));

    expect(await defaultWorkspaceRunning(workspace, false)).toBe(false);
  });

  it("is for its running gateway", async () => {
    const pid = await startStandInGateway(home);
    fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
    writeGatewayInfo(path.join(home, "gateway.json"), { port: workspace.port, pid });

    expect(await defaultWorkspaceRunning(workspace, false)).toBe(true);
  });
});
