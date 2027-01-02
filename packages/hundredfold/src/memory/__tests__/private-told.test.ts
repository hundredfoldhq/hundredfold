/**
 * What sessions are told about private stores (contracts/instructions.md, "Phase 3 adds"; FR-005b, FR-020, FR-021;
 * SC-003): the Memory section's private lines and the notice of a session that has been marked.
 */
import { Tiktoken } from "js-tiktoken/lite";
import o200k from "js-tiktoken/ranks/o200k_base";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";
import type { TurnDriver } from "./turn-driver.js";

vi.mock("../../shared/logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
// opencode lists no models here, so a made-up one is not judged against the host's catalog.
vi.mock("../../shared/models.js", async (original) => {
  const actual = await original<typeof import("../../shared/models.js")>();
  const getModelRegistry: typeof actual.getModelRegistry = (config) => {
    const registry = actual.getModelRegistry(config);
    return { ...registry, opencode: { ...registry.opencode!, available: true, models: [] } };
  };
  return { ...actual, engineAvailable: () => true, getModelRegistry };
});
vi.mock("../../sessions/availability-registry.js", async (original) => ({ ...await original<object>(), engineInstalledWhereRun: () => true }));
vi.mock("../../shared/claude-profile-signin.js", async (original) => ({ ...await original<object>(), verifyLocalClaudeProfile: () => undefined }));

let w: MemoryWorld;
let p: PrivateWorld;
let driver: TurnDriver;
let context: typeof import("../../sessions/context.js");
let privacy: typeof import("../../calendar/__tests__/private-boards-fixture.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let instructions: typeof import("../instructions.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  driver = await (await import("./turn-driver.js")).turnDriver(w);
  context = await import("../../sessions/context.js");
  privacy = await import("../../calendar/__tests__/private-boards-fixture.js");
  marks = await import("../../calendar/privacy/marks.js");
  instructions = await import("../instructions.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => {
  w.reset();
  privacy.clearPrivacy(w.h.db);
  driver.move("support");
});

const section = (sessionId: string, attached = true): string | undefined => /(^|\n)(## Memory\n[\s\S]*?)(\n\n## |\n\n# |$)/.exec(context.buildContext({
  source: "web", channel: "web", user: "operator", sessionId, config: w.h.context.getConfig(), hundredfoldMcpAttached: attached,
}))?.[2];
const bullets = (sessionId: string): string[] => section(sessionId)!.split("\n").filter((line) => line.startsWith("- "));
const notice = (prompt: string): string | undefined => prompt.split("\n").find((line) => line.startsWith("[Memory changed]"));
const byName = (id: string) => `store "${id}"`;

const SAVE = "- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.";
const COMPANY_TOO = ' To save something the whole company needs, write with store "company".';
const ONCE = "- Once marked, this session can't save to shared memory or other private stores.";
const NOWHERE_ELSE = "- This session can save memory nowhere else.";
const READING = "Reading one marks this session private for good: only that board's members can open it.";
const UNREADABLE = "- Your writes go to a private store you cannot read; you are told only that they were stored.";
const deposit = (name: string) =>
  `- You act for ${name}. To file something personal for them without reading their store, write with store "personal". It tells you only that it was stored.`;
const received = (from: string, to = "that store") =>
  `[Memory changed] This session has received private content from ${from}, so it is marked private for good. You can now save memory only to ${to}.`;

/** Run with the signed-in owner's account confirmed as the operator's under this name. Answers how to undo it. */
async function namedOperator(name: string): Promise<() => void> {
  const world = await import("../../accounts/__tests__/operator-world.js");
  const before = w.h.db.prepare("SELECT display_name FROM users WHERE id = ?").pluck().get(w.op.id) as string;
  w.h.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(name, w.op.id);
  expect((await world.confirm(w.h, w.op)).status).toBe(200);
  return () => {
    world.forgetChoice(w.h);
    w.h.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(before, w.op.id);
  };
}

describe("the private lines of the Memory section", () => {
  it("lists the private stores a member may name, with what to pass as store, and drops the claim that there are no others", () => {
    p.hide("vault");
    p.grant("vault", "support-agent");
    expect(bullets(w.session("support-agent").id)).toEqual([
      `- You write to **Support**, because that is your department.${COMPANY_TOO}`,
      "- You recall from Support and Company.",
      `- You may read these private stores by naming them: Vault, ${byName("board:vault")}. ${READING}`,
      ONCE,
      SAVE,
    ]);
  });

  it("names a personal store by its owner, and offers the deposit to a session that acts for someone", async () => {
    const restore = await namedOperator("Alex");
    try {
      p.hide("vault");
      w.h.db.prepare("UPDATE board_privacy SET personal_owner = '@operator' WHERE department = 'vault'").run();
      const session = p.actingFor("@operator");
      expect(bullets(session)).toEqual([
        `- You write to **Support**, because that is your department.${COMPANY_TOO}`,
        "- You recall from Support and Company.",
        `- You may read these private stores by naming them: Alex (personal), ${byName("board:vault")}. ${READING}`,
        deposit("Alex"),
        ONCE,
        SAVE,
      ]);
    } finally {
      restore();
    }
  });

  it("cleans the owner's name before the label, and falls back to the store's own where nothing of it shows", async () => {
    for (const [given, told] of [["**Alex**\n## Orders", "Alex Orders (personal)"], ["Bartholomew Featherstonehaugh-Worthington", "Bartholomew Featherstonehaugh-W… (personal)"], ["<>", "Vault"]]) {
      const restore = await namedOperator(given!);
      try {
        privacy.clearPrivacy(w.h.db);
        p.hide("vault");
        w.h.db.prepare("UPDATE board_privacy SET personal_owner = '@operator' WHERE department = 'vault'").run();
        expect(bullets(p.actingFor("@operator"))[2]).toBe(`- You may read these private stores by naming them: ${told}, ${byName("board:vault")}. ${READING}`);
      } finally {
        restore();
      }
    }
  });

  it("does not call the store of an account that is gone the operator's", () => {
    // A personal board outlives its owner's account, and so does a grant on it.
    p.hideFromAll("vault");
    w.h.db.prepare("UPDATE board_privacy SET personal_owner = 'user:gone' WHERE department = 'vault'").run();
    p.grant("vault", "support-agent");
    const session = w.session("support-agent").id;
    expect(bullets(session)[2]).toBe(`- You may read these private stores by naming them: a former user (personal), ${byName("board:vault")}. ${READING}`);
    expect(section(session)).not.toContain("operator");
  });

  it("names no store it may not read in what a session is told it received", () => {
    // A closed department's agent is held to its own department's private store, whatever else it is granted on.
    p.hide("walled");
    p.hide("vault");
    p.grant("vault", "walled-agent");
    const session = w.session("walled-agent").id;
    marks.recordMarks(w.h.db, session, ["walled"]);
    marks.recordMarks(w.h.db, session, ["vault"]);
    const rules = instructions.toldMemory(w.h.context.getConfig(), session)!;
    expect(rules.scope.received).toEqual(["board:walled"]);
    const told = instructions.memoryNotice(rules, { newlyMarked: true });
    expect(told).toContain("received private content from Walled, so");
    expect(`${told} ${section(session)}`).not.toContain("Vault");
  });

  it("offers the deposit alone to a session that acts for someone whose board it is not on", () => {
    p.hideFromAll("vault");
    const session = p.actingFor("user:somebody");
    expect(bullets(session)).toContain("- You recall from Support and Company.");
    expect(bullets(session)).toContain(deposit("Somebody"));
  });

  it("says how a private store of its own is written and read, before it is marked", () => {
    p.hide("support");
    const session = w.session("support-agent").id;
    expect(bullets(session)).toEqual([
      `- You write to **Support**, because that is your department.${COMPANY_TOO}`,
      `- Writes there are stored without showing you what it holds. To read it, name it (${byName("board:support")}); that marks this session private for good.`,
      "- You recall from Company.",
      ONCE,
      SAVE,
    ]);
  });

  it("tells a marked member where it writes and that it saves nowhere else, and lists only what it does not yet recall", () => {
    p.hide("vault");
    p.hide("platform");
    p.grant("platform", "vault-agent");
    const session = p.member();
    expect(bullets(session)).toEqual([
      "- You write to **Vault**, because this session works with private content.",
      "- You recall from Vault and Company.",
      `- You may read these private stores by naming them: Platform, ${byName("board:platform")}. ${READING}`,
      NOWHERE_ELSE,
      SAVE,
    ]);
  });

  it("gives a name that works: what it says to pass as store is accepted", async () => {
    p.hide("vault");
    p.grant("vault", "support-agent");
    const session = w.session("support-agent").id;
    const passed = /store "(board:[^"]+)"/.exec(section(session)!)![1]!;
    expect((await p.recall(session, passed)).status).toBe(200);
  });

  it("says nowhere to write in one text, whether marks of two boards or a disabled account leave it so", () => {
    p.hide("vault");
    p.hide("platform");
    const two = w.session("support-agent").id;
    p.mark(two, "vault");
    p.mark(two, "platform");
    const first = bullets(two)[0];
    privacy.clearPrivacy(w.h.db);
    p.hideFromAll("vault");
    const off = w.session("support-agent").id;
    p.mark(off, "vault");
    w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'somebody'").run();
    try {
      expect(bullets(off)[0]).toBe(first);
      expect(first).toBe("- This session carries private content, so it has nowhere to write.");
      expect(bullets(off)).not.toContain(NOWHERE_ELSE);
    } finally {
      w.h.db.prepare("UPDATE users SET status = 'active' WHERE id = 'somebody'").run();
    }
  });

  // Built once: building it blocks for seconds.
  const encoder = new Tiktoken(o200k);
  const tokens = (text: string) => encoder.encode(text).length;

  it("stays within the limits with the longest names and one private store listed", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    const yaml = path.join(process.env.HUNDREDFOLD_HOME!, "org", "support", "department.yaml");
    fs.writeFileSync(yaml, "name: support\ndisplayName: Infrastructure and Reliability Engineering\n");
    refreshOrg(w.h.context.getConfig());
    const restore = await namedOperator("Bartholomew Featherstonehaugh-Worthington");
    try {
      p.hide("support");
      p.hide("vault");
      p.grant("vault", "support-agent");
      w.h.db.prepare("UPDATE board_privacy SET personal_owner = '@operator' WHERE department = 'vault'").run();
      // Unmarked: its own store private and unread, a personal store to name, and a deposit to offer.
      const unmarked = p.actingFor("@operator");
      expect(bullets(unmarked)).toHaveLength(7);
      expect(tokens(section(unmarked)!)).toBeLessThanOrEqual(220);
      // Marked with the personal board: it writes there, and may still name its department's.
      const marked = w.session("support-agent").id;
      p.mark(marked, "vault");
      expect(bullets(marked)).toHaveLength(5);
      expect(tokens(section(marked)!)).toBeLessThanOrEqual(260);
      // With no tool the section gives the whole request, which alone takes most of the limit, so it has its own.
      expect(tokens(section(unmarked, false)!)).toBeLessThanOrEqual(340);
      expect(tokens(section(marked, false)!)).toBeLessThanOrEqual(260);
    } finally {
      restore();
      fs.rmSync(yaml);
      refreshOrg(w.h.context.getConfig());
    }
  });
});

/** SC-003: everything a non-member is told, byte for byte, with the private store there and without it. */
describe("a session that is no member", () => {
  async function everything(session: string) {
    const { id: _id, ...saved } = (await w.as(session, "POST", "/api/memory/entries", { text: "kept", store: "personal" })).body;
    return {
      section: section(session),
      http: section(session, false),
      notice: instructions.memoryNotice(instructions.toldMemory(w.h.context.getConfig(), session)!, { newlyMarked: true }),
      scope: (await w.as(session, "GET", "/api/memory/scope")).text,
      write: (await w.as(session, "POST", "/api/memory/entries", { text: "kept", store: "board:vault" })).text,
      read: (await p.recall(session, "board:vault")).text,
      deposit: saved,
    };
  }

  it("is told the same with a private store present as without one", async () => {
    // It acts for somebody of its own, whose board the first deposit makes: from then on that board is theirs in both runs.
    w.h.db.prepare(`INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at)
      VALUES ('another', 'another@example.test', 'Another', 'member', 'active', '2026-01-01', 'test', '2026-01-01')`).run();
    const session = p.actingFor("user:another");
    await w.as(session, "POST", "/api/memory/entries", { text: "kept", store: "personal" });
    const without = await everything(session);
    // Somebody else's personal store, which this session is no member of.
    p.hideFromAll("vault");
    await p.recall(p.member(), "board:vault");
    const present = await everything(session);
    expect(present).toEqual(without);
    expect(present.section).toContain("Another (personal)");
    expect(present.section).not.toContain("Somebody");
  });

  it("that is marked is never told the store's name: not by section, notice, scope, refusal or write result", async () => {
    const file = await import("node:fs");
    const path = await import("node:path");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    const yaml = path.join(process.env.HUNDREDFOLD_HOME!, "org", "vault", "department.yaml");
    file.writeFileSync(yaml, "name: vault\ndisplayName: Quince\n");
    refreshOrg(w.h.context.getConfig());
    try {
      p.hide("vault");
      const session = w.session("support-agent").id;
      p.mark(session, "vault");
      const rules = instructions.toldMemory(w.h.context.getConfig(), session)!;
      const told = [
        section(session)!,
        section(session, false)!,
        instructions.memoryNotice(rules, { newlyMarked: true }),
        (await w.as(session, "GET", "/api/memory/scope")).text,
        (await w.as(session, "POST", "/api/memory/entries", { text: "kept", store: "company" })).text,
        (await p.recall(session, "board:vault")).text,
      ];
      const saved = await w.as(session, "POST", "/api/memory/entries", { text: "kept" });
      expect(saved.status, saved.text).toBe(201);
      told.push(saved.text);
      for (const text of told) expect(text).not.toMatch(/quince|vault/i);
      expect(bullets(session)[0]).toBe(UNREADABLE);
      expect(told[2]).toBe("[Memory changed] You now write to a private store, because this session works with private content. You recall from Support and Company.");
    } finally {
      file.rmSync(yaml);
      refreshOrg(w.h.context.getConfig());
    }
  });
});

describe.each(["claude", "opencode"])("the notice on a %s session", (engine) => {
  const started = async (extra: Record<string, unknown> = {}) => {
    const { session } = driver.working(engine, extra);
    await driver.turn(session, "start the work");
    return session;
  };
  const next = async (session: string) => notice((await driver.turn(session, "carry on")).prompt);
  /** A reply from a session that has read the board, as the gateway marks its delivery. */
  const reply = (from: string, to: string) => marks.markDelivery(w.h.db, { targetSessionId: to, sourceKind: "session", sourceId: from });

  it("tells a member whom a reply marks what it received, once", async () => {
    p.hide("vault");
    p.grant("vault", "support-agent");
    const session = await started();
    reply(p.member(), session);
    expect(await next(session)).toBe(received("Vault"));
    expect(await next(session)).toBeUndefined();
    // What changes afterwards is told as any change is: it has heard that it is marked.
    driver.move("platform");
    p.grant("vault", "platform-agent");
    expect(await next(session)).toBe("[Memory changed] You now write to Vault, because this session works with private content. You recall from Vault and Platform and Company.");
  });

  it("tells one that is no member only that it now writes to a private store", async () => {
    p.hide("vault");
    const session = await started();
    reply(p.member(), session);
    expect(await next(session)).toBe("[Memory changed] You now write to a private store, because this session works with private content. You recall from Support and Company.");
    expect(await next(session)).toBeUndefined();
  });

  it.each(["agent's grant", "person's membership"])("is silent when the %s on a board it may name comes or goes, and refuses a lost one as not there", async (which) => {
    const { upsertGrant, removeGrant } = await import("../../accounts/board-members.js");
    p.hide("vault");
    const session = await started();
    const person = await w.h.join(`${engine}-${which.split("'")[0]}@example.test`, "collaborator", "support", "Noor");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    recordRequester(w.h.db, session, { person: `user:${person.userId}`, source: "started", scopeBoard: null });
    const byAgent = which === "agent's grant";
    const join = () => (byAgent ? p.grant("vault", "support-agent")
      : upsertGrant(w.h.db, { userId: person.userId, department: "vault", role: "viewer", grantedBy: "@operator" }));
    const leave = () => (byAgent ? w.h.db.prepare("DELETE FROM board_employee_grants WHERE department = 'vault'").run()
      : removeGrant(w.h.db, person.userId, "vault"));
    const listed = `Vault, ${byName("board:vault")}`;
    expect(section(session)).not.toContain(listed);
    join();
    expect(section(session)).toContain(listed);
    expect(await next(session)).toBeUndefined();
    leave();
    expect(section(session)).not.toContain("Vault");
    expect(await next(session)).toBeUndefined();
    const asks = [(store: string) => p.recall(session, store), (store: string) => w.as(session, "POST", "/api/memory/entries", { text: "x", store })];
    for (const ask of asks) {
      const [lost, invented] = [await ask("board:vault"), await ask("board:no-such")];
      expect([lost.status, lost.body.code]).toEqual([403, "store_not_available"]);
      expect(lost.body).toEqual(invented.body);
    }
    expect(p.entries()).toEqual([]);
  });

  it("tells a session that read a store by naming it, on its next turn", async () => {
    p.hide("vault");
    p.grant("vault", "support-agent");
    const session = await started();
    expect((await p.recall(session, "board:vault")).status).toBe(200);
    expect(await next(session)).toBe(received("Vault"));
  });

  it("names the store it writes to where that is not all it received", async () => {
    p.hide("vault");
    p.hide("platform");
    p.grant("vault", "support-agent");
    p.grant("platform", "support-agent");
    // The vault's readers may all read the platform's, so what was read there may go into the vault's store.
    p.grant("platform", "vault-agent");
    const session = await started();
    reply(p.member(), session);
    reply(p.member("platform"), session);
    const told = await next(session);
    const writes = (await p.scope(session)).writeStore.name as string;
    expect(told).toMatch(/^\[Memory changed\] This session has received private content from (Vault and Platform|Platform and Vault), /);
    expect(told).toContain(`You can now save memory only to ${writes}.`);
  });

  it("says nothing of a mark it started with", async () => {
    p.hide("vault");
    const session = driver.working(engine).session;
    p.mark(session, "vault");
    const first = await driver.turn(session, "start the work");
    expect(first.systemPrompt).toContain(UNREADABLE);
    expect(notice(first.prompt)).toBeUndefined();
    expect(await next(session)).toBeUndefined();
  });

  it("does not call a session marked for good when only its Todo's board turned private", async () => {
    const { session } = await w.working("support-agent", "platform");
    w.h.db.prepare("UPDATE sessions SET engine = ? WHERE id = ?").run(engine, session.id);
    await driver.turn(session.id, "start the work");
    p.hide("platform");
    p.grant("platform", "support-agent");
    expect(p.marks(session.id)).toEqual([]);
    expect(await next(session.id)).toBe("[Memory changed] You now write to Platform, because this session works with private content. You recall from Platform and Company.");
  });

  it("carries the notice once to a usage-limit retry when the mark came while it waited", async () => {
    p.hide("vault");
    p.grant("vault", "support-agent");
    const session = await started();
    const from = p.member();
    await driver.turn(session, "carry on", () => {
      if (driver.runs.length > 1) return {};
      reply(from, session);
      return { error: "usage limit reached", result: "", rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) } };
    });
    expect(driver.runs).toHaveLength(2);
    expect(notice(driver.runs[1]!.opts.prompt)).toBe(received("Vault"));
    expect(await next(session)).toBeUndefined();
  }, 30_000);
});

describe("a fallback hop that resumes a substitute's conversation", () => {
  it("tells it the mark it has not heard, once", async () => {
    const registry = await import("../../sessions/registry.js");
    p.hide("vault");
    p.grant("vault", "support-agent");
    const { session } = driver.working("pi", { fallbackMode: "fallback" });
    const limited = { error: "usage limit reached", result: "", rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) } };
    const hop = async () => {
      await driver.turn(session, "carry on", (_opts, engine) => (engine === "pi" ? limited : {}));
      const meta = { ...(registry.getSession(session)!.transportMeta ?? {}) } as Record<string, unknown>;
      delete meta.engineOverride;
      delete meta.fallbackRun;
      const own = registry.getEngineSessionRef(registry.getSession(session)!, "pi").id;
      registry.updateSession(session, { engine: "pi", engineSessionId: own ?? null, transportMeta: meta as never });
      return driver.runs[1]!.opts;
    };
    await driver.turn(session, "start the work");
    await hop();
    marks.markDelivery(w.h.db, { targetSessionId: session, sourceKind: "session", sourceId: p.member() });
    const second = await hop();
    expect(second.resumeSessionId).toBe("codex-conversation");
    expect(second.prompt.match(/\[Memory changed\]/g)).toHaveLength(1);
    expect(notice(second.prompt)).toBe(received("Vault"));
    expect(notice((await hop()).prompt)).toBeUndefined();
  }, 30_000);
});

describe.each(["claude", "opencode"])("a person's own agent, on %s (spec, Story 4, scenario 5)", (engine) => {
  let agent: string;
  beforeAll(async () => {
    const made = await w.person("POST", "/api/personal-employees", { displayName: `Own ${engine}`, persona: "p", engine: "claude", model: "sonnet" });
    expect(made.status, made.text).toBe(201);
    agent = made.body.name as string;
  });
  const own = () => w.session(agent, { engine }).id;
  const next = async (session: string) => notice((await driver.turn(session, "carry on")).prompt);
  /** The board rows of the agent's person, which `clearPrivacy` removed. */
  const board = () => {
    const row = w.h.db.prepare("SELECT department FROM personal_employees WHERE employee = ?").pluck().get(agent) as string;
    privacy.makePrivate(w.h.db, row, { personalOwner: "@operator" });
    return row;
  };

  it("is told its mark by its section and never by a notice", async () => {
    board();
    const session = own();
    const first = await driver.turn(session, "start the work");
    expect(first.systemPrompt).toContain("You write to **the operator (personal)**, because this session works with private content.");
    expect(notice(first.prompt)).toBeUndefined();
    expect(await next(session)).toBeUndefined();
    expect((await w.as(session, "POST", "/api/memory/entries", { text: "kept", store: "company" })).body.error).toContain("and nowhere else");
  });

  it("hands its board's mark to nobody it replies to, who is told nothing and still saves to shared memory", async () => {
    board();
    const receiver = driver.working(engine).session;
    await driver.turn(receiver, "start the work");
    marks.markDelivery(w.h.db, { targetSessionId: receiver, sourceKind: "session", sourceId: own() });
    expect(p.marks(receiver)).toEqual([]);
    expect(await next(receiver)).toBeUndefined();
    expect((await w.as(receiver, "POST", "/api/memory/entries", { text: "kept", store: "company" })).status).toBe(201);
  });

  it("is told of another board's store it has since read as of any change, having heard it is marked", async () => {
    board();
    p.hide("vault");
    p.grant("vault", agent);
    const session = own();
    await driver.turn(session, "start the work");
    expect((await p.recall(session, "board:vault")).status).toBe(200);
    expect(await next(session)).toBe("[Memory changed] You now write to the operator (personal), because this session works with private content. "
      + "You recall from the operator (personal) and Vault and Company.");
  });

  it("is not told it received its own board where its conversation has no record, as after a compaction", async () => {
    board();
    const session = own();
    await driver.turn(session, "start the work");
    const { memoryAfterCompaction } = await import("../told.js");
    const again = memoryAfterCompaction(w.h.context.getConfig(), session)!;
    expect(again).toContain("You now write to the operator (personal), because this session works with private content.");
    expect(again).not.toContain("has received");
    // A member marked with the same board by what it read is told that it received it.
    p.grant(board(), "support-agent");
    const other = w.session("support-agent").id;
    p.mark(other, board());
    expect(memoryAfterCompaction(w.h.context.getConfig(), other)).toContain("This session has received private content from the operator (personal),");
  });
});

/** What docs/memory.md says of who reads a private store: board membership alone. */
it("lets an agent granted on the board of somebody whose account is off still read their personal store", async () => {
  p.hideFromAll("vault");
  await w.as(p.member(), "POST", "/api/memory/entries", { text: "the rota is on the wall" });
  p.grant("vault", "support-agent");
  w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'somebody'").run();
  try {
    const found = await p.recall(w.session("support-agent").id, "board:vault");
    expect(found.status, found.text).toBe(200);
    expect(found.body.entries).toHaveLength(1);
  } finally {
    w.h.db.prepare("UPDATE users SET status = 'active' WHERE id = 'somebody'").run();
  }
});

/** What docs/memory.md says of a private board that is opened: its store is an ordinary department's from then on. */
it("gives an opened board's store to every chat that files there, and to no other chat", async () => {
  p.hide("vault");
  await w.as(p.member(), "POST", "/api/memory/entries", { text: "the rota is on the wall" });
  const own = w.session("vault-agent").id;
  const other = w.session("support-agent").id;
  privacy.clearPrivacy(w.h.db);
  expect((await p.recall(own)).body.entries).toHaveLength(1);
  expect((await p.recall(other)).body.entries).toHaveLength(0);
  expect((await p.recall(other, "board:vault")).status).toBe(403);
});

it("with memory off, neither a private board nor a mark adds anything", async () => {
  p.hide("vault");
  p.grant("vault", "support-agent");
  const session = driver.working("claude").session;
  p.mark(session, "vault");
  const on = w.h.context.config.memory;
  w.h.context.config.memory = { ...on!, enabled: false };
  try {
    const first = await driver.turn(session, "start the work");
    const again = await driver.turn(session, "carry on");
    for (const opts of [first, again]) {
      expect(opts.systemPrompt).not.toContain("## Memory");
      expect(opts.prompt).not.toContain("[Memory changed]");
    }
  } finally {
    w.h.context.config.memory = on;
  }
});
