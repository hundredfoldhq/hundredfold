/** SC-002: each engine's real first prompt holds the Memory section, and a resumed one the change notice. */
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { TurnDriver } from "./turn-driver.js";
import { conversationOf, WIRE_ENGINES, wireText } from "./engine-wire.js";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  const { recordingProcess, FAKE_MUSE } = await import("./engine-wire.js");
  const spawn = (bin: string, args: string[], options: never) =>
    [bin, ...args].includes(FAKE_MUSE) ? actual.spawn(bin, args, options) : recordingProcess(bin, args);
  return { ...actual, spawn: vi.fn(spawn) };
});
vi.mock("node-pty", async () => ({ spawn: vi.fn((await import("./engine-wire.js")).recordingPty) }));
vi.mock("../../engines/sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class { port = 0; async start() { return 41400; } stop() {} },
}));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/availability-registry.js", async (original) => ({ ...await original<object>(), engineInstalledWhereRun: () => true }));
vi.mock("../../shared/claude-profile-signin.js", async (original) => ({ ...await original<object>(), verifyLocalClaudeProfile: () => undefined }));
vi.mock("../../sessions/claude-auth-watch.js", async (original) => ({ ...await original<object>(), refuseClaudeLaunch: () => undefined, observeClaudeTurnOutcome: () => {} }));

let w: MemoryWorld;
let driver: TurnDriver;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  driver = await (await import("./turn-driver.js")).turnDriver(w);
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => {
  w.reset();
  vi.stubEnv("FAKE_MUSE_STATE_DIR", path.join(process.env.HUNDREDFOLD_HOME!, "fake-muse"));
});

describe.each(WIRE_ENGINES)("%s", (engine) => {
  it("is told of its memory on its first prompt, and on a resumed one that its Todo moved", async () => {
    const { session, todo } = driver.working(engine);
    const conversation = await conversationOf(engine);
    const first = await driver.turn(session, "start the work", { sessionId: conversation });
    const opening = await wireText(engine, first, "start the work");
    expect(opening).toContain("## Memory");
    expect(opening).toContain("You write to **Support**");
    expect(opening).not.toContain("[Memory changed]");

    driver.move(todo, "platform");
    const second = await driver.turn(session, "carry on please");
    expect(second.resumeSessionId).toBe(conversation);
    const resumed = await wireText(engine, second, "carry on please");
    expect(resumed).toContain(`[Memory changed] You now write to Platform, because this session works on ${todo} on that board. You recall from Platform and Company.`);
    // Claude Code is given its system prompt on every start, so the section there is the new one; the others resume without it.
    if (engine !== "claude") expect(resumed).not.toContain("## Memory");
  }, 30_000);
});
