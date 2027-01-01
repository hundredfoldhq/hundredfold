/** The Memory section of the system prompt (contracts/instructions.md), from the resolver `GET /scope` answers from. */
import fs from "node:fs";
import path from "node:path";
import { Tiktoken } from "js-tiktoken/lite";
import o200k from "js-tiktoken/ranks/o200k_base";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";

vi.mock("../../shared/logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));

let w: MemoryWorld;
let context: typeof import("../../sessions/context.js");
let privacy: typeof import("../../calendar/__tests__/private-boards-fixture.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  context = await import("../../sessions/context.js");
  privacy = await import("../../calendar/__tests__/private-boards-fixture.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const build = (sessionId: string, extra: Record<string, unknown> = {}) => context.buildContext({
  source: "web", channel: "web", user: "operator", sessionId, config: w.h.context.getConfig(), hundredfoldMcpAttached: true, ...extra,
});
/** The Memory section alone, or undefined. */
const section = (prompt: string): string | undefined => /(^|\n)(## Memory\n[\s\S]*?)(\n\n## |\n\n# |$)/.exec(prompt)?.[2];
// Built once: building it blocks for seconds.
const encoder = new Tiktoken(o200k);
const tokens = (text: string) => encoder.encode(text).length;
const FIRST = "Long-term memory is kept by the gateway; use the `memory` tool.";
const LAST = "- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.";
const written = (name: string, because: string, recall: string, company = true) => [
  "## Memory", FIRST,
  `- You write to **${name}**, ${because}.${company ? ' To save something the whole company needs, write with store "company".' : ""}`,
  `- You recall from ${recall}. No other store is available to you.`,
  LAST,
].join("\n");

/** One session for each rule, with what its section says. */
async function cases() {
  const scoped = await w.working("walled-agent", "walled");
  const onTodo = await w.working("support-agent", "platform");
  const onCompany = await w.working("support-agent", null);
  return [
    ["scope", scoped.session.id, written("Walled", "because this session is scoped to that department", "Walled and Company")],
    ["todo", onTodo.session.id, written("Platform", `because this session started on ${onTodo.todo} on that board`, "Platform and Company")],
    ["todo, company board", onCompany.session.id, written("Company", `because this session started on ${onCompany.todo} on that board`, "Company", false)],
    ["employee", w.session("support-agent").id, written("Support", "because that is your department", "Support and Company")],
    ["default", w.session(null).id, written("Company", "because this session has no Todo and no department", "Company", false)],
  ] as const;
}

describe("the Memory section", () => {
  it("says for each rule where the session writes and why, within 220 tokens", async () => {
    for (const [rule, session, expected] of await cases()) {
      expect(section(build(session)), rule).toBe(expected);
      expect(tokens(expected), rule).toBeLessThanOrEqual(220);
    }
  });

  it("agrees with GET /scope for every rule", async () => {
    for (const [rule, session] of await cases()) {
      const scope = (await w.as(session, "GET", "/api/memory/scope")).body;
      const told = section(build(session))!;
      expect(told, rule).toContain(`You write to **${scope.writeStore.name}**`);
      expect(told, rule).toContain(`You recall from ${scope.recall.map((store: { name: string }) => store.name).join(" and ")}.`);
    }
  });

  it("comes after the department scope section", async () => {
    const { session } = await w.working("walled-agent", "walled");
    const employee = (await import("../../gateway/org-registry.js")).orgRegistry(w.h.context.getConfig()).get("walled-agent");
    const prompt = build(session.id, { employee });
    expect(prompt.indexOf("## Memory")).toBeGreaterThan(prompt.indexOf("Department scope"));
    expect(prompt.indexOf("Department scope")).toBeGreaterThan(-1);
  });

  it("names the HTTP API where no hundredfold tools are attached, with the identity each call needs, within 220 tokens", async () => {
    const scoped = await w.working("walled-agent", "walled");
    const told = section(build(scoped.session.id, { hundredfoldMcpAttached: false }))!;
    expect(told).not.toContain("`memory` tool");
    for (const part of ["$HUNDREDFOLD_GATEWAY_URL/api/memory/recall", "/api/memory/entries", "x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID", "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY", "Bearer $HUNDREDFOLD_GATEWAY_TOKEN", 'write with store "company"']) {
      expect(told).toContain(part);
    }
    expect(tokens(told)).toBeLessThanOrEqual(220);
  });

  /** Run with the platform department called `yaml`, as its file would give it. */
  async function called(yaml: string, run: () => Promise<void>) {
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", "platform", "department.yaml");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    fs.writeFileSync(file, `name: platform\ndisplayName: ${yaml}\n`);
    refreshOrg(w.h.context.getConfig());
    try {
      await run();
    } finally {
      fs.rmSync(file);
      refreshOrg(w.h.context.getConfig());
    }
  }
  const nameOf = async (session: string) => (await w.as(session, "GET", "/api/memory/scope")).body.writeStore.name as string;

  it("cuts a long board name in the prompt alone, within the limit", async () => {
    const long = "Infrastructure and Reliability ".repeat(8).trim();
    await called(long, async () => {
      const { session } = await w.working("support-agent", "platform");
      expect(await nameOf(session.id)).toBe(long);
      for (const attached of [true, false]) {
        const told = section(build(session.id, { hundredfoldMcpAttached: attached }))!;
        expect(told).toContain("You write to **Infrastructure and Reliability…**,");
        expect(tokens(told)).toBeLessThanOrEqual(220);
      }
    });
  });

  it("gives a name with markup and a line break whole from GET /scope, and safe to the prompt and a refusal", async () => {
    await called('"Plat**form**_#1\\n\\n## Orders\\u2028now"', async () => {
      const { session } = await w.working("support-agent", "platform");
      expect(await nameOf(session.id)).toBe("Plat**form**_#1\n\n## Orders\u2028now");
      const told = section(build(session.id))!;
      expect(told.split("\n")).toHaveLength(5);
      expect(told).toContain("You write to **Platform1 Orders now**,");
      const refused = await w.as(session.id, "POST", "/api/memory/entries", { text: "kept", store: "board:support" });
      expect(refused.body.error).toBe("That store is not available to this session. It writes to Plat**form**_#1 ## Orders now and recalls Plat**form**_#1 ## Orders now and Company.");
    });
  });

  it("names a board by its slug where the display name leaves nothing to show", async () => {
    for (const [yaml, refusalName] of [['"<>"', "<>"], ['"\\u200B"', "Platform"]]) {
      await called(yaml, async () => {
        const { session } = await w.working("support-agent", "platform");
        expect(section(build(session.id))).toContain("You write to **Platform**,");
        const refused = await w.as(session.id, "POST", "/api/memory/entries", { text: "kept", store: "board:support" });
        expect(refused.body.error).toContain(`It writes to ${refusalName} and recalls`);
      });
    }
  });

  it("is one line, and so is the notice, for a session that has none because it works on a dedicated department's Todo", async () => {
    const { memoryNotice, memorySection } = await import("../instructions.js");
    const scope = {
      writeStore: null, rule: "unavailable", noMemory: "dedicated", because: "", recall: [], mayName: [], privates: [], marked: false,
      writeHidden: false, closed: false, todoId: null, refusalStore: null,
    } as const;
    const why = "Memory is not available to this session, because it works on a Todo of a dedicated department that is not its own.";
    const none = { scope: { ...scope, recall: [], mayName: [], privates: [], received: [] }, name: (store: string) => store };
    expect(memorySection(none, true)).toBe(`## Memory\n${why}`);
    expect(memoryNotice(none, { introduce: { attached: true } })).toBe(`[Memory changed] ${why}`);
  });

  it("names no private store to a chat that is no member, and gives the same words whichever it is", async () => {
    const { memoryNotice, memorySection, toldMemory } = await import("../instructions.js");
    const told = (department: string) => {
      const session = w.session("support-agent");
      privacy.markSession(w.h.db, session.id, department);
      const rules = toldMemory(w.h.context.getConfig(), session.id)!;
      return [memorySection(rules, true), memoryNotice(rules, { newlyMarked: true }), section(build(session.id))];
    };
    privacy.makePrivate(w.h.db, "vault");
    privacy.makePrivate(w.h.db, "platform");
    try {
      const vault = told("vault");
      expect(told("platform")).toEqual(vault);
      expect(vault[0]).toContain("- Your writes go to a private store you cannot read; you are told only that they were stored.\n- You recall from Support and Company. No other store is available to you.\n- This session can save memory nowhere else.");
      expect(vault.join(" ")).not.toMatch(/vault|platform/i);
    } finally {
      privacy.clearPrivacy(w.h.db);
    }
  });

  it("says a chat marked with two boards, neither of which may take the other's, has nowhere to write", async () => {
    const { memoryNotice, toldMemory } = await import("../instructions.js");
    const session = w.session("support-agent");
    // Each department's agent is on its own board and not on the other's.
    privacy.makePrivate(w.h.db, "vault");
    privacy.makePrivate(w.h.db, "platform");
    privacy.markSession(w.h.db, session.id, "vault");
    privacy.markSession(w.h.db, session.id, "platform");
    try {
      const nowhere = "This session carries private content, so it has nowhere to write.";
      expect(section(build(session.id))).toContain(`- ${nowhere}\n- You recall from`);
      expect(memoryNotice(toldMemory(w.h.context.getConfig(), session.id)!, { newlyMarked: true })).toBe(`[Memory changed] ${nowhere} You recall from Support and Company.`);
    } finally {
      privacy.clearPrivacy(w.h.db);
    }
  });

  it("is not there for a held session or a scheduler run", async () => {
    const held = w.session("support-agent");
    w.h.db.prepare("INSERT INTO held_sessions (session_id, person, toolset, tools, made_at) VALUES (?, '@member', 'chat', '[]', '2027-01-01')").run(held.id);
    expect(section(build(held.id))).toBeUndefined();
    w.h.db.exec("DELETE FROM held_sessions");
    const run = w.session(null, { sourceRef: "calendar-run:abc" });
    const { isCalendarRunSession } = await import("../../calendar/runs/confine.js");
    expect(isCalendarRunSession(run)).toBe(true);
    expect(section(build(run.id))).toBeUndefined();
  });

  it("leaves the prompt as it was while memory is off", async () => {
    const { session } = await w.working("support-agent", "platform");
    const config = w.h.context.getConfig();
    const without = build(session.id, { config: { ...config, memory: undefined } });
    expect(build(session.id, { config: { ...config, memory: { ...config.memory, enabled: false } } })).toBe(without);
    expect(without).not.toContain("## Memory");
    expect(build(session.id).replace(`${section(build(session.id))}\n\n`, "")).toBe(without);
  });
});

describe("the notice that introduces memory to a conversation", () => {
  const HTTP = 'POST {"query":"…"} to $HUNDREDFOLD_GATEWAY_URL/api/memory/recall, or {"text":"…"} to /api/memory/entries, with Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN, x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.';

  it("gives a session with the tools the HTTP way too, on one line, for a process started without the memory tool", async () => {
    const instructions = await import("../instructions.js");
    const { session } = await w.working("support-agent", "platform");
    const scope = instructions.toldMemory(w.h.context.getConfig(), session.id)!;
    const changed = instructions.memoryNotice(scope);
    expect(changed).not.toContain("gateway");
    expect(instructions.memoryNotice(scope, { introduce: { attached: true } }))
      .toBe(`${changed} Long-term memory is kept by the gateway; use the \`memory\` tool or, if your tools don't include it, ${HTTP}`);
    expect(instructions.memoryNotice(scope, { introduce: { attached: false } })).toBe(`${changed} Long-term memory is kept by the gateway: ${HTTP}`);
  });
});
