import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BLOCKED_NOTE_RETIRED } from "../../work-items/blocker-comment.js";
import { parseStatusUpdateFields } from "../../gateway/work-item-status-fields.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../toolkit.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-mcp-block-"));

let buildWorkItemTools: typeof import("../work-item-tools.js").buildWorkItemTools;

beforeAll(async () => {
  ({ buildWorkItemTools } = await import("../work-item-tools.js"));
});

interface SeenCall { url: string; method: string; body?: unknown }

/** A gateway that always answers 200, so what the tool SENDS (or whether it sends at all) is the assertion. */
function stub() {
  const calls: SeenCall[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: typeof input === "string" ? input : input.toString(),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return { status: 200, text: async () => JSON.stringify({ workItem: { id: "JIN-1", status: "blocked" } }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { calls, ctx: { gatewayUrl: "http://gateway.test", fetchFn, callerSessionId: "sess-1", sessionCapability: "cap-1" } satisfies HundredfoldMcpContext };
}

const update = (): HundredfoldMcpTool => {
  const t = buildWorkItemTools().find((tool) => tool.name === "update_work_item");
  if (!t) throw new Error("no update_work_item");
  return t;
};

describe("update_work_item — blocking is a comment first", () => {
  it("tells the agent to comment before blocking, and no longer calls the note required for blocked", () => {
    const tool = update();
    expect(tool.description).toMatch(/blocked: comment_work_item first/);
    const note = (tool.inputSchema.properties as Record<string, { description: string }>).note.description;
    expect(note).toMatch(/in_review summary/);
    expect(note).not.toMatch(/blocked/);
  });

  it("does not call an empty note the retired blocker note: the tool's own non-empty rule answers it, as for every status", async () => {
    const { calls, ctx } = stub();
    for (const note of ["", "   "]) {
      const mcp = await update().handler({ id: "JIN-1", status: "blocked", note }, ctx).catch((err: Error) => err);
      expect((mcp as Error).message).toMatch(/note must be a non-empty string when provided/);
    }
    expect(calls).toEqual([]);
  });

  it.each([
    ["a note", "waiting on the vendor"],
    ["a note padded with whitespace", "  waiting  "],
  ])("refuses %s on a move to blocked with the route's own words, before any gateway call", async (_label, note) => {
    const { calls, ctx } = stub();
    const mcp = await update().handler({ id: "JIN-1", status: "blocked", note }, ctx).catch((err: Error) => err);
    expect((mcp as Error).message).toBe(BLOCKED_NOTE_RETIRED);
    expect(calls).toEqual([]);
  });

  it("is the same sentence the route refuses with", () => {
    const route = parseStatusUpdateFields({ status: "blocked", note: "x" }, "blocked", false);
    expect(route).toEqual({ ok: false, status: 400, error: BLOCKED_NOTE_RETIRED });
  });

  it("still sends a blocked move without a note, and the in_review note through unchanged", async () => {
    const { calls, ctx } = stub();
    await update().handler({ id: "JIN-1", status: "blocked", unblockHint: { what: "approve it", who: "the operator" } }, ctx);
    await update().handler({ id: "JIN-1", status: "in_review", note: "Opened the change." }, ctx);
    expect(calls.map((call) => call.body)).toEqual([
      { status: "blocked", unblockHint: { what: "approve it", who: "the operator" } },
      { status: "in_review", note: "Opened the change." },
    ]);
  });
});
