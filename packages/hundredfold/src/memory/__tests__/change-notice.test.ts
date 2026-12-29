/** The change notice (contracts/instructions.md): when a resumed conversation is told, and when it stays owed. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { TurnDriver } from "./turn-driver.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/availability-registry.js", async (original) => ({ ...await original<object>(), engineInstalledWhereRun: () => true }));
vi.mock("../../shared/claude-profile-signin.js", async (original) => ({ ...await original<object>(), verifyLocalClaudeProfile: () => undefined }));

let w: MemoryWorld;
let driver: TurnDriver;
let privacy: typeof import("../../calendar/__tests__/private-boards-fixture.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  driver = await (await import("./turn-driver.js")).turnDriver(w);
  privacy = await import("../../calendar/__tests__/private-boards-fixture.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const notice = (prompt: string): string | undefined => prompt.split("\n").find((line) => line.startsWith("[Memory changed]"));
const moved = (todo: string) => `[Memory changed] You now write to Platform, because this session works on ${todo} on that board. You recall from Platform and Company.`;

async function started(engine = "codex", extra: Record<string, unknown> = {}) {
  const made = driver.working(engine, extra);
  const first = await driver.turn(made.session, "start the work");
  return { ...made, first };
}
const next = async (session: string, prompt = "carry on", answer?: Parameters<TurnDriver["turn"]>[2]) => notice((await driver.turn(session, prompt, answer)).prompt);
const told = (session: string) => w.h.db.prepare("SELECT told FROM session_memory_scope WHERE session_id = ?").pluck().get(session) as string | null;

describe("a resumed conversation", () => {
  it("is told once that its Todo moved, after the sender's text", async () => {
    const { session, todo, first } = await started();
    expect(notice(first.prompt)).toBeUndefined();
    expect(first.systemPrompt).toContain("You write to **Support**");
    expect(await next(session)).toBeUndefined();
    driver.move(todo, "platform");
    const opts = await driver.turn(session, "carry on");
    expect(opts.prompt.startsWith(`carry on\n\n${moved(todo)}`)).toBe(true);
    expect(await next(session)).toBeUndefined();
  });

  it("keeps it owed through a slash command", async () => {
    const { session, todo } = await started();
    driver.move(todo, "platform");
    expect(await next(session, "/status")).toBeUndefined();
    expect(await next(session)).toBe(moved(todo));
  });

  it("keeps it owed after a turn that failed", async () => {
    const { session, todo } = await started();
    driver.move(todo, "platform");
    expect(await next(session, "carry on", { error: "the engine broke", result: "", cost: 0.01, numTurns: 1 })).toBe(moved(todo));
    expect(await next(session)).toBe(moved(todo));
    expect(await next(session)).toBeUndefined();
  });

  it("is owed a change made while a turn was running", async () => {
    const { session, todo } = await started();
    expect(await next(session, "carry on", () => { driver.move(todo, "platform"); return {}; })).toBeUndefined();
    expect(await next(session)).toBe(moved(todo));
  });

  it("is told memory is not available once its board goes private, and told again when it opens", async () => {
    const { session, todo } = await started();
    privacy.makePrivate(w.h.db, "support");
    expect(await next(session)).toBe("[Memory changed] This session now works with private content, so memory is not available to it yet.");
    expect(await next(session)).toBeUndefined();
    privacy.clearPrivacy(w.h.db);
    expect(await next(session)).toBe(`[Memory changed] You now write to Support, because this session works on ${todo} on that board. You recall from Support and Company.`);
  });

  it("is told when the session is marked mid-run", async () => {
    const { session } = await started();
    privacy.makePrivate(w.h.db, "vault");
    privacy.markSession(w.h.db, session, "vault");
    expect(await next(session)).toBe("[Memory changed] This session now works with private content, so memory is not available to it yet.");
    privacy.clearPrivacy(w.h.db);
  });

  it("gets nothing while memory is off, and is told afresh when it is on again", async () => {
    const { session, todo } = await started();
    const on = w.h.context.config.memory;
    w.h.context.config.memory = { ...on!, enabled: false };
    driver.move(todo, "platform");
    const off = await driver.turn(session, "carry on");
    expect(off.prompt).not.toContain("[Memory changed]");
    expect(off.systemPrompt).not.toContain("## Memory");
    expect(told(session)).toBeNull();
    driver.move(todo, "support");
    w.h.context.config.memory = on;
    // The same stores as before it was turned off, and still not silent; a conversation that may never have heard of memory is told how to reach it.
    expect(await next(session)).toBe(`[Memory changed] You now write to Support, because this session works on ${todo} on that board. You recall from Support and Company. Long-term memory is kept by the gateway: POST {"query":"…"} to $HUNDREDFOLD_GATEWAY_URL/api/memory/recall, or {"text":"…"} to /api/memory/entries, with Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN, x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.`);
    expect(await next(session)).toBeUndefined();
  });

  it.each(["not json", "[1]", "null", "7", '{"codex-conversation":5}'])("counts a record that reads %s as not told", async (raw) => {
    const { session } = await started();
    w.h.db.prepare("UPDATE session_memory_scope SET told = ? WHERE session_id = ?").run(raw, session);
    expect(await next(session)).toContain("You now write to Support");
    expect(await next(session)).toBeUndefined();
  });

  it("is judged by what that engine's conversation was told, not another's", async () => {
    const registry = await import("../../sessions/registry.js");
    const { session, todo } = await started("codex");
    const to = (engine: string) => registry.switchSessionTarget(session, { engine } as never);
    to("grok");
    driver.move(todo, "platform");
    const fresh = await driver.turn(session, "over here now");
    expect([notice(fresh.prompt), fresh.resumeSessionId]).toEqual([undefined, undefined]);
    expect(fresh.systemPrompt).toContain("You write to **Platform**");
    to("codex");
    const back = await driver.turn(session, "and back");
    expect(back.resumeSessionId).toBe("codex-conversation");
    expect(notice(back.prompt)).toBe(moved(todo));
    expect(JSON.parse(told(session)!)).toEqual({ "codex-conversation": expect.any(String), "grok-conversation": expect.any(String) });
  });

  it("is never stored by a transcript sync, while a sender's own words that open with the label are", async () => {
    const { session, todo } = await started("claude");
    const { transcriptEntryText } = await import("../../gateway/external-turns.js");
    const read = (content: string) => transcriptEntryText({ type: "user", message: { content } })?.content;
    driver.move(todo, "platform");
    const { prompt } = await driver.turn(session, "carry on");
    expect(prompt).toContain("[Memory changed]");
    expect(read(prompt)).toBe("carry on");
    const own = "[Memory changed] is the label I keep seeing.\n\nWhat does it mean?";
    expect(read(own)).toBe(own);
    expect(read("tell me about [Memory changed] lines")).toBe("tell me about [Memory changed] lines");
  });
});

describe("a usage limit", () => {
  const limited = () => ({ error: "usage limit reached", result: "", rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) } });

  it("carries the notice once to the retry, with a change that came while it waited", async () => {
    const { session, todo } = await started("codex");
    driver.move(todo, "platform");
    await driver.turn(session, "carry on", () => {
      if (driver.runs.length > 1) return {};
      driver.move(todo, "walled");
      return limited();
    });
    expect(driver.runs.map((run) => run.engine)).toEqual(["codex", "codex"]);
    expect(notice(driver.runs[0]!.opts.prompt)).toBe(moved(todo));
    const retry = driver.runs[1]!.opts.prompt;
    expect(retry.match(/\[Memory changed\]/g)).toHaveLength(1);
    expect(notice(retry)).toContain("You now write to Walled");
    expect(await next(session)).toBeUndefined();
  }, 30_000);

  it("gives a fallback's fresh conversation the section alone, and its resumed one the notice it is owed", async () => {
    const registry = await import("../../sessions/registry.js");
    const { session, todo } = await started("pi", { fallbackMode: "fallback" });
    const hop = async () => {
      await driver.turn(session, "carry on", (_opts, engine) => (engine === "pi" ? limited() : {}));
      expect(driver.runs.map((run) => run.engine)).toEqual(["pi", "codex"]);
      const { opts } = driver.runs[1]!;
      return opts;
    };
    const backOnOwn = () => {
      const meta = { ...(registry.getSession(session)!.transportMeta ?? {}) } as Record<string, unknown>;
      delete meta.engineOverride;
      delete meta.fallbackRun;
      const own = registry.getEngineSessionRef(registry.getSession(session)!, "pi").id;
      registry.updateSession(session, { engine: "pi", engineSessionId: own ?? null, transportMeta: meta as never });
    };
    const first = await hop();
    expect([first.resumeSessionId, notice(first.prompt)]).toEqual([undefined, undefined]);
    expect(first.systemPrompt).toContain("You write to **Support**");
    backOnOwn();
    driver.move(todo, "platform");
    const second = await hop();
    expect(second.resumeSessionId).toBe("codex-conversation");
    expect(second.prompt.match(/\[Memory changed\]/g)).toHaveLength(1);
    expect(notice(second.prompt)).toBe(moved(todo));
    backOnOwn();
    const third = await hop();
    expect(notice(third.prompt)).toBeUndefined();
  }, 30_000);
});

describe("a compaction that moves a conversation to a new id", () => {
  it("takes what it was told with it", async () => {
    const { carryMemoryTold } = await import("../told.js");
    const { session } = await started("codex");
    carryMemoryTold(session, "codex-conversation", "after-compaction");
    const record = JSON.parse(told(session)!) as Record<string, string>;
    expect(record["after-compaction"]).toBe(record["codex-conversation"]);
    carryMemoryTold(session, "never-told", "elsewhere");
    expect(JSON.parse(told(session)!)).not.toHaveProperty("elsewhere");
  });
});
