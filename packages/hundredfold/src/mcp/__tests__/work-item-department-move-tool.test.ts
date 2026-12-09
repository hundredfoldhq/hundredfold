import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../toolkit.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-mcp-dept-move-"));

let buildWorkItemTools: typeof import("../work-item-tools.js").buildWorkItemTools;

beforeAll(async () => {
  ({ buildWorkItemTools } = await import("../work-item-tools.js"));
});

/** A gateway that answers with whatever the test hands it, so both what the tool SENDS and what it makes of the answer are assertable. */
function stub(status = 200, payload: unknown = { id: "TST-1", department: "labs", moved: [], refused: [] }) {
  const calls: Array<{ method?: string; url: string; body?: unknown }> = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ method: init?.method, url: String(input), body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return { status, text: async () => JSON.stringify(payload) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { calls, ctx: { gatewayUrl: "http://gateway.test", fetchFn, callerSessionId: "sess-1", sessionCapability: "cap-1" } satisfies HundredfoldMcpContext };
}

const tool = (): HundredfoldMcpTool => {
  const found = buildWorkItemTools().find((t) => t.name === "move_work_item_department");
  if (!found) throw new Error("no tool move_work_item_department");
  return found;
};

describe("move_work_item_department", () => {
  it("takes an id and a department, and an optional includeSubtasks", () => {
    expect(tool().inputSchema.required).toEqual(["id", "department"]);
    expect(Object.keys(tool().inputSchema.properties).sort()).toEqual(["department", "id", "includeSubtasks"]);
  });

  it("posts to the department route and sends includeSubtasks only when asked", async () => {
    const { calls, ctx } = stub();
    await tool().handler({ id: "TST-1", department: "labs", includeSubtasks: true }, ctx);
    await tool().handler({ id: "TST-1", department: "labs" }, ctx);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", "http://gateway.test/api/work-items/TST-1/department", { department: "labs", includeSubtasks: true }],
      ["POST", "http://gateway.test/api/work-items/TST-1/department", { department: "labs" }],
    ]);
  });

  it("hands the route's report back as it is, and says when sub-tasks were refused", async () => {
    const report = { id: "TST-1", department: "labs", moved: [{ id: "TST-1" }], refused: [{ id: "TST-2", error: "nope" }], idsChanged: false };
    const result = await tool().handler({ id: "TST-1", department: "labs", includeSubtasks: true }, stub(200, report).ctx) as Record<string, unknown>;
    expect(result).toMatchObject(report);
    expect(String(result.hint)).toMatch(/refused/);
  });

  it("hands a refusal back unsoftened, with its status", async () => {
    const forbidden = { error: "moving Todo TST-1 to another department is the operator's decision: it works only in a chat the operator opened" };
    await expect(tool().handler({ id: "TST-1", department: "labs" }, stub(403, forbidden).ctx)).rejects.toThrow(/refused \(403\).*the operator's decision/);
    const stranded = { error: "moving TST-1 to department \"labs\" would strand Todos: TST-1 (held by someone)", code: "department-boundary" };
    await expect(tool().handler({ id: "TST-1", department: "labs" }, stub(409, stranded).ctx)).rejects.toThrow(/conflicted \(409\).*held by someone/);
  });

  it("validates locally, without calling the gateway", async () => {
    const silent = stub(500, { error: "must not run" });
    await expect(tool().handler({ id: "nope", department: "labs" }, silent.ctx)).rejects.toThrow(/canonical Todo ID/);
    await expect(tool().handler({ id: "TST-1" }, silent.ctx)).rejects.toThrow(/department/);
    await expect(tool().handler({ id: "TST-1", department: "labs", includeSubtasks: "yes" }, silent.ctx)).rejects.toThrow(/boolean/);
    expect(silent.calls).toEqual([]);
  });

  it("points edit_work_item's department refusal at it", async () => {
    const edit = buildWorkItemTools().find((t) => t.name === "edit_work_item")!;
    await expect(edit.handler({ id: "TST-1", body: "x", department: "labs" }, stub().ctx)).rejects.toThrow(/move_work_item_department/);
  });
});
