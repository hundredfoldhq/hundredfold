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
  driver.move("support");
  vi.stubEnv("FAKE_MUSE_STATE_DIR", path.join(process.env.HUNDREDFOLD_HOME!, "fake-muse"));
});

describe.each(WIRE_ENGINES)("%s", (engine) => {
  it("is given its store's pinned entries on its first prompt, and no notice for one pinned since", async () => {
    const pinned = async (text: string) => {
      const made = await w.person("POST", "/api/memory/entries", { text, store: "support" });
      expect((await w.person("PUT", `/api/memory/entries/${made.body.id}/pin`, { pinned: true })).status).toBe(200);
    };
    await pinned("the refund limit is 100");
    const { session } = driver.working(engine);
    const conversation = await conversationOf(engine);
    const first = await driver.turn(session, "start the work", { sessionId: conversation });
    const opening = await wireText(engine, first, "start the work");
    expect(opening).toContain("### Pinned");
    // Some engines send it inside JSON, so the quotes round it are not looked for.
    expect(opening).toContain("the refund limit is 100");

    await pinned("release day is Thursday");
    const second = await driver.turn(session, "carry on please");
    expect(second.resumeSessionId).toBe(conversation);
    const resumed = await wireText(engine, second, "carry on please");
    expect(resumed).not.toContain("[Memory changed]");
    // Claude Code is handed its instructions on every start, so the new pin is in what it is passed, though it resumes with
    // the ones it recorded first. The others are passed none.
    if (engine === "claude") expect(resumed).toContain("release day is Thursday");
    else expect(resumed).not.toContain("release day is Thursday");
  }, 30_000);

  it("is told of its memory on its first prompt, and on a resumed one that its employee moved", async () => {
    const { session } = driver.working(engine);
    const conversation = await conversationOf(engine);
    const first = await driver.turn(session, "start the work", { sessionId: conversation });
    const opening = await wireText(engine, first, "start the work");
    expect(opening).toContain("## Memory");
    expect(opening).toContain("You write to **Support**");
    expect(opening).not.toContain("[Memory changed]");

    driver.move("platform");
    const second = await driver.turn(session, "carry on please");
    expect(second.resumeSessionId).toBe(conversation);
    const resumed = await wireText(engine, second, "carry on please");
    expect(resumed).toContain(`[Memory changed] You now write to Platform, because that is your department. You recall from Platform and Company.`);
    // This is what an engine is passed, not what it sends on. Claude Code is passed its system prompt on every start, so the
    // section there is the new one, though 2.1.358 resumes with the first it recorded. The others are passed none.
    if (engine !== "claude") expect(resumed).not.toContain("## Memory");
  }, 30_000);
});
