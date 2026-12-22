import { expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("../server.js", () => ({
  startGateway: async () => {
    calls.push("gateway");
    throw new Error("stop here");
  },
}));
vi.mock("../launch-record.js", () => ({ recordLaunch: () => { calls.push("record"); } }));
vi.mock("../../migrations/sync-on-boot.js", () => ({ syncShippedSkills: () => { calls.push("skills"); } }));

const { startForeground } = await import("../lifecycle.js");

// A session resumed while the gateway boots must not find the previous launch's mark in the home.
it("replaces the launch mark before the gateway runs anything", async () => {
  await expect(startForeground({} as never)).rejects.toThrow("stop here");
  expect(calls[0]).toBe("record");
  expect(calls).toContain("gateway");
});
