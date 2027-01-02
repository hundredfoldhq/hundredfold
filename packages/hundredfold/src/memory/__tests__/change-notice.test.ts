/** The change notice (contracts/instructions.md): when a resumed conversation is told, and when it stays owed. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { TurnDriver } from "./turn-driver.js";

// opencode lists no models here, so the chain's made-up ones are not judged against the host's catalog.
vi.mock("../../shared/models.js", async (original) => {
  const actual = await original<typeof import("../../shared/models.js")>();
  const getModelRegistry: typeof actual.getModelRegistry = (config) => {
    const registry = actual.getModelRegistry(config);
    return { ...registry, opencode: { ...registry.opencode!, available: true, models: [] } };
  };
  return { ...actual, engineAvailable: () => true, getModelRegistry };
});
vi.mock("../../sessions/availability-registry.js", async (original) => ({ ...await original<object>(), engineInstalledWhereRun: () => true }));
// The host's own Claude login is never asked about: a test says when preflight refuses it.
const login = vi.hoisted(() => ({ refusal: undefined as string | undefined }));
vi.mock("../../sessions/claude-auth-watch.js", async (original) => ({
  ...await original<object>(), refuseClaudeLaunch: () => login.refusal, observeClaudeTurnOutcome: () => {},
}));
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
beforeEach(() => {
  w.reset();
  login.refusal = undefined;
  driver.move("support");
  for (const engine of Object.keys(driver.engines)) delete driver.engines[engine];
});

const notice = (prompt: string): string | undefined => prompt.split("\n").find((line) => line.startsWith("[Memory changed]"));
const moved = "[Memory changed] You now write to Platform, because that is your department. You recall from Platform and Company.";

async function started(engine = "codex", extra: Record<string, unknown> = {}) {
  const made = driver.working(engine, extra);
  const first = await driver.turn(made.session, "start the work");
  return { ...made, first };
}
const next = async (session: string, prompt = "carry on", answer?: Parameters<TurnDriver["turn"]>[2]) => notice((await driver.turn(session, prompt, answer)).prompt);
const told = (session: string) => w.h.db.prepare("SELECT told FROM session_memory_scope WHERE session_id = ?").pluck().get(session) as string | null;

describe("a resumed conversation", () => {
  it("is told once that its employee moved department, after the sender's text", async () => {
    const { session, first } = await started();
    expect(notice(first.prompt)).toBeUndefined();
    expect(first.systemPrompt).toContain("You write to **Support**");
    expect(await next(session)).toBeUndefined();
    driver.move("platform");
    const opts = await driver.turn(session, "carry on");
    expect(opts.prompt.startsWith(`carry on\n\n${moved}`)).toBe(true);
    expect(await next(session)).toBeUndefined();
  });

  it("keeps it owed through a slash command", async () => {
    const { session } = await started();
    driver.move("platform");
    expect(await next(session, "/status")).toBeUndefined();
    expect(await next(session)).toBe(moved);
  });

  it("keeps it owed after a turn that failed", async () => {
    const { session } = await started();
    driver.move("platform");
    expect(await next(session, "carry on", { error: "the engine broke", result: "", cost: 0.01, numTurns: 1 })).toBe(moved);
    expect(await next(session)).toBe(moved);
    expect(await next(session)).toBeUndefined();
  });

  it("is owed a change made while a turn was running", async () => {
    const { session } = await started();
    expect(await next(session, "carry on", () => { driver.move("platform"); return {}; })).toBeUndefined();
    expect(await next(session)).toBe(moved);
  });

  it("is told what its board's going private changes, and told again when it opens", async () => {
    const { session } = await started();
    privacy.makePrivate(w.h.db, "support");
    // Its own department's store, now private: it writes there and recalls it only by naming it (FR-005a), which a
    // conversation that keeps its first section is told here or nowhere.
    expect(await next(session)).toBe("[Memory changed] You now write to Support, because that is your department. Writes there are stored without showing "
      + 'you what it holds. To read it, name it (store "board:support"); that marks this session private for good. You recall from Company.');
    expect(await next(session)).toBeUndefined();
    privacy.clearPrivacy(w.h.db);
    expect(await next(session)).toBe("[Memory changed] You now write to Support, because that is your department. You recall from Support and Company.");
  });

  it("is told when the session is marked mid-run", async () => {
    const { session } = await started();
    privacy.makePrivate(w.h.db, "vault");
    privacy.markSession(w.h.db, session, "vault");
    // It is no member of the board, so it is told where it writes and never the name.
    expect(await next(session)).toBe("[Memory changed] You now write to a private store, because this session works with private content. You recall from Support and Company.");
    privacy.clearPrivacy(w.h.db);
  });

  it("gets nothing while memory is off, and is told afresh when it is on again", async () => {
    const { session } = await started();
    const on = w.h.context.config.memory;
    w.h.context.config.memory = { ...on!, enabled: false };
    driver.move("platform");
    const off = await driver.turn(session, "carry on");
    expect(off.prompt).not.toContain("[Memory changed]");
    expect(off.systemPrompt).not.toContain("## Memory");
    expect(told(session)).toBeNull();
    driver.move("support");
    w.h.context.config.memory = on;
    // The same stores as before it was turned off, and still not silent; a conversation that may never have heard of memory is told how to reach it.
    expect(await next(session)).toBe(`[Memory changed] You now write to Support, because that is your department. You recall from Support and Company. Long-term memory is kept by the gateway: POST {"query":"…"} to $HUNDREDFOLD_GATEWAY_URL/api/memory/recall, or {"text":"…"} to /api/memory/entries, with Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN, x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.`);
    expect(await next(session)).toBeUndefined();
  });

  it.each(["not json", "[1]", "null", "7", '{"codex-conversation":5}'])("counts a record that reads %s as not told", async (raw) => {
    const { session } = await started();
    w.h.db.prepare("UPDATE session_memory_scope SET told = ? WHERE session_id = ?").run(raw, session);
    expect(await next(session)).toContain("You now write to Support");
    expect(await next(session)).toBeUndefined();
  });

  it("is told again once a command has moved its conversation to a new id, which begins empty", async () => {
    const { session } = await started("claude");
    await driver.turn(session, "/status");
    expect(await next(session)).toBeUndefined();
    await driver.turn(session, "/clear", { sessionId: "after-the-command" });
    const again = await next(session, "carry on", { sessionId: "after-the-command" });
    expect(again).toMatch(/^\[Memory changed\] You now write to Support, .* Long-term memory is kept by the gateway/);
    expect(await next(session, "carry on", { sessionId: "after-the-command" })).toBeUndefined();
  });

  it("is not told twice when its conversation began with a command, whose prompt had the section", async () => {
    const { session } = driver.working("claude");
    expect((await driver.turn(session, "/review")).systemPrompt).toContain("You write to **Support**");
    expect(await next(session)).toBeUndefined();
  });

  it("counts a late recovery of a failed turn as heard", async () => {
    const { session } = await started("claude");
    driver.move("platform");
    const opts = await driver.turn(session, "carry on", { error: "the engine broke", result: "", cost: 0.01, numTurns: 1 });
    expect(notice(opts.prompt)).toBe(moved);
    opts.onLateRecovery!({ result: "here after all", sessionId: "claude-conversation" });
    await vi.waitFor(() => expect(w.h.db.prepare("SELECT status FROM sessions WHERE id = ?").pluck().get(session)).toBe("idle"));
    expect(await next(session)).toBeUndefined();
  });

  it("is judged by what that engine's conversation was told, not another's", async () => {
    const registry = await import("../../sessions/registry.js");
    const { session } = await started("codex");
    const to = (engine: string) => registry.switchSessionTarget(session, { engine } as never);
    to("grok");
    driver.move("platform");
    const fresh = await driver.turn(session, "over here now");
    expect([notice(fresh.prompt), fresh.resumeSessionId]).toEqual([undefined, undefined]);
    expect(fresh.systemPrompt).toContain("You write to **Platform**");
    to("codex");
    const back = await driver.turn(session, "and back");
    expect(back.resumeSessionId).toBe("codex-conversation");
    expect(notice(back.prompt)).toBe(moved);
    expect(JSON.parse(told(session)!)).toEqual({ "codex-conversation": expect.any(String), "grok-conversation": expect.any(String) });
  });

  it("is never stored by a transcript sync, while a sender's own words that open with the label are", async () => {
    const { session } = await started("claude");
    const { transcriptEntryText } = await import("../../gateway/external-turns.js");
    const read = (content: string) => transcriptEntryText({ type: "user", message: { content } })?.content;
    driver.move("platform");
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
    const { session } = await started("codex");
    driver.move("platform");
    await driver.turn(session, "carry on", () => {
      if (driver.runs.length > 1) return {};
      driver.move("vault");
      return limited();
    });
    expect(driver.runs.map((run) => run.engine)).toEqual(["codex", "codex"]);
    expect(notice(driver.runs[0]!.opts.prompt)).toBe(moved);
    const retry = driver.runs[1]!.opts.prompt;
    expect(retry.match(/\[Memory changed\]/g)).toHaveLength(1);
    expect(notice(retry)).toContain("You now write to Vault");
    expect(await next(session)).toBeUndefined();
  }, 30_000);

  it("says nothing to the retry of a conversation's first turn, which the section told", async () => {
    const { session } = driver.working("codex");
    await driver.turn(session, "start the work", () => (driver.runs.length > 1 ? {} : limited()));
    expect(driver.runs.map((run) => run.opts.resumeSessionId)).toEqual([undefined, "codex-conversation"]);
    expect(notice(driver.runs[1]!.opts.prompt)).toBeUndefined();
    expect(await next(session)).toBeUndefined();
  }, 30_000);

  it("tells the retry of a first turn a change that came while it waited, and no more than that", async () => {
    const { session } = driver.working("codex");
    await driver.turn(session, "start the work", () => {
      if (driver.runs.length > 1) return {};
      driver.move("platform");
      return limited();
    });
    expect(notice(driver.runs[1]!.opts.prompt)).toBe(moved);
  }, 30_000);

  it("says nothing to a fallback link that takes up the thread a first turn started", async () => {
    // opencode keeps one session store, so a link to another of its providers resumes the thread on another model.
    driver.engines.opencode = { fallback: [{ engine: "opencode", model: "other/model" }] };
    const { session } = driver.working("opencode", { fallbackMode: "fallback", model: "first/model" });
    await driver.turn(session, "start the work", () => (driver.runs.length > 1 ? {} : limited()));
    expect(driver.runs.map((run) => [run.opts.model, run.opts.resumeSessionId])).toEqual([["first/model", undefined], ["other/model", "opencode-conversation"]]);
    expect(notice(driver.runs[1]!.opts.prompt)).toBeUndefined();
  }, 30_000);

  it("gives a fallback's fresh conversation the section alone, and its resumed one the notice it is owed", async () => {
    const registry = await import("../../sessions/registry.js");
    const { session } = await started("pi", { fallbackMode: "fallback" });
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
    driver.move("platform");
    const second = await hop();
    expect(second.resumeSessionId).toBe("codex-conversation");
    expect(second.prompt.match(/\[Memory changed\]/g)).toHaveLength(1);
    expect(notice(second.prompt)).toBe(moved);
    backOnOwn();
    const third = await hop();
    expect(notice(third.prompt)).toBeUndefined();
  }, 30_000);
});

describe("a refused Claude login", () => {
  const refused = (_opts: unknown, engine: string) => (engine === "claude" ? { error: "Interactive turn failed: authentication_failed", result: "", sessionId: "" } : {});
  const ran = () => driver.runs.map((run) => [run.engine, run.opts.resumeSessionId, notice(run.opts.prompt)]);
  beforeEach(() => { driver.engines.claude = { fallback: ["codex"] }; });

  it("gives the target that takes the turn the section alone, and leaves the refused conversation owed its change", async () => {
    const registry = await import("../../sessions/registry.js");
    const { session } = await started("claude");
    driver.move("platform");
    await driver.turn(session, "carry on", refused);
    expect(ran()).toEqual([["claude", "claude-conversation", moved], ["codex", undefined, undefined]]);
    expect(driver.runs[1]!.opts.systemPrompt).toContain("You write to **Platform**");
    expect(JSON.parse(told(session)!)).toHaveProperty("codex-conversation");

    registry.updateSession(session, { engine: "claude", engineSessionId: "claude-conversation", transportMeta: null });
    expect(await next(session)).toBe(moved);
    expect(await next(session)).toBeUndefined();
  }, 30_000);

  it("tells the target the same when preflight refuses the login, without launching on it", async () => {
    const { session } = await started("claude");
    driver.move("platform");
    login.refusal = "Claude is not logged in on this host";
    await driver.turn(session, "carry on");
    expect(ran()).toEqual([["codex", undefined, undefined]]);
    expect(driver.runs[0]!.opts.systemPrompt).toContain("You write to **Platform**");

    driver.move("vault");
    expect(await next(session)).toContain("You now write to Vault");
  }, 30_000);
});

describe("a compaction, which may leave out what the conversation was told", () => {
  const TOLD_AGAIN = /^\[Memory changed\] You now write to Support, .* Long-term memory is kept by the gateway/;

  it.each(["claude-conversation", "after-compaction"])("has the turn it made room for tell it again (on %s)", async (id) => {
    const registry = await import("../../sessions/registry.js");
    driver.engines.claude = { autoCompact: { enabled: true, maxContextTokens: 1000, minContextTokens: 100 } };
    const { session } = await started("claude");
    registry.updateSession(session, { lastContextTokens: 500_000 });
    await driver.turn(session, "carry on", (opts) => (
      opts.prompt.startsWith("/compact") ? { sessionId: id, compaction: { preTokens: 500_000, postTokens: 10 }, contextTokens: 10 } : { sessionId: id }
    ));
    expect(driver.runs.map((run) => [run.opts.prompt.split(" ")[0], run.opts.resumeSessionId])).toEqual([["/compact", "claude-conversation"], ["carry", id]]);
    expect(notice(driver.runs[1]!.opts.prompt)).toMatch(TOLD_AGAIN);
    expect(await next(session, "carry on", { sessionId: id })).toBeUndefined();
  });

  it("has the next turn tell it again after a compaction that was asked for", async () => {
    const { session } = await started("claude");
    await driver.turn(session, "/compact", { compaction: {} });
    expect(await next(session)).toMatch(TOLD_AGAIN);
    expect(await next(session)).toBeUndefined();
  });

  it("gives Claude Code the line back after one of its own, as things stand", async () => {
    const { memoryAfterCompaction } = await import("../told.js");
    const config = w.h.context.getConfig();
    const { session } = await started("claude");
    expect(memoryAfterCompaction(config, session)).toMatch(TOLD_AGAIN);
    driver.move("platform");
    expect(memoryAfterCompaction(config, session)).toContain("You now write to Platform");
    expect(memoryAfterCompaction({ ...config, memory: { ...config.memory!, enabled: false } }, session)).toBeUndefined();
  });

  it("gives the line back in the very turn that first told the conversation, which has no record yet", async () => {
    const { memoryAfterCompaction } = await import("../told.js");
    const { session } = await started("claude");
    w.h.db.prepare("UPDATE session_memory_scope SET told = NULL WHERE session_id = ?").run(session);
    let line: string | undefined;
    const { prompt } = await driver.turn(session, "carry on", () => {
      line = memoryAfterCompaction(w.h.context.getConfig(), session);
      return {};
    });
    expect(notice(prompt)).toMatch(TOLD_AGAIN);
    expect(line).toMatch(TOLD_AGAIN);
    expect(await next(session)).toBeUndefined();
  });
});

describe("a quick side session", () => {
  it("is told nothing of memory, on a first turn or a resumed one", async () => {
    const made = driver.working("claude", { transportMeta: { quickPreset: true } });
    const first = await driver.turn(made.session, "one question");
    const second = await driver.turn(made.session, "and another");
    expect([second.quick, second.resumeSessionId]).toEqual([true, "claude-conversation"]);
    expect([first.prompt, second.prompt].map(notice)).toEqual([undefined, undefined]);
    const { memoryAfterCompaction } = await import("../told.js");
    expect(memoryAfterCompaction(w.h.context.getConfig(), made.session)).toBeUndefined();
  });
});
