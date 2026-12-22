import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hf-launch-order-"));
vi.stubEnv("HUNDREDFOLD_HOME", home);
const calls: string[] = [];
const underway = vi.hoisted(() => vi.fn(() => true));
vi.mock("../server.js", () => ({
  startGateway: async () => {
    calls.push("gateway");
    throw new Error("stop here");
  },
}));
vi.mock("../launch-record.js", () => ({ recordLaunch: () => { calls.push("record"); }, launchUnderway: underway }));
vi.mock("../../migrations/sync-on-boot.js", () => ({ syncShippedSkills: () => { calls.push("skills"); } }));

const { daemonGivesWay, startForeground } = await import("../lifecycle.js");

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

// A session resumed while the gateway boots must not find the previous launch's mark in the home.
it("replaces the launch mark before the gateway runs anything", async () => {
  await expect(startForeground({} as never)).rejects.toThrow("stop here");
  expect(calls[0]).toBe("record");
  expect(calls).toContain("gateway");
});

it("gives way to another launch only when told to, and withdraws only its own PID file", () => {
  const pidFile = path.join(home, "gateway.pid");
  fs.writeFileSync(pidFile, String(process.pid));
  expect(daemonGivesWay(["node", "daemon-entry.js"])).toBe(false);
  underway.mockReturnValueOnce(false);
  expect(daemonGivesWay(["node", "daemon-entry.js", "--if-stopped"])).toBe(false);
  expect(fs.existsSync(pidFile)).toBe(true);
  expect(daemonGivesWay(["node", "daemon-entry.js", "--if-stopped"])).toBe(true);
  expect(fs.existsSync(pidFile)).toBe(false);
  fs.writeFileSync(pidFile, "1");
  expect(daemonGivesWay(["node", "daemon-entry.js", "--if-stopped"])).toBe(true);
  expect(fs.readFileSync(pidFile, "utf8")).toBe("1");
});
