import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

vi.mock("../server.js", () => ({ startGateway: async () => async () => {} }));
vi.mock("../launch-record.js", () => ({ recordLaunch: () => {}, launchUnderway: () => false }));
vi.mock("../../migrations/sync-on-boot.js", () => ({ syncShippedSkills: () => {} }));

const { startForeground } = await import("../lifecycle.js");
const { PID_FILE } = await import("../../shared/paths.js");

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(PID_FILE, { force: true });
});

describe("a gateway exiting", () => {
  /** What `startForeground` asks to have run when the process exits, without ending this one. */
  async function atExit(): Promise<() => void> {
    const on = vi.spyOn(process, "on").mockImplementation(() => process);
    await startForeground({} as HundredfoldConfig);
    const listener = on.mock.calls.find(([event]) => event === "exit")?.[1] as () => void;
    on.mockRestore();
    return listener;
  }

  it("removes the PID file that names it, and leaves one that names a successor", async () => {
    const exit = await atExit();
    fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });

    fs.writeFileSync(PID_FILE, String(process.pid));
    exit();
    expect(fs.existsSync(PID_FILE)).toBe(false);

    fs.writeFileSync(PID_FILE, String(process.ppid));
    exit();
    expect(fs.readFileSync(PID_FILE, "utf-8")).toBe(String(process.ppid));
  });
});
