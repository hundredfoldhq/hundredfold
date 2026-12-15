import { beforeAll, describe, expect, it } from "vitest";
import { as, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import type { Session } from "../../shared/types.js";
import type { WorkItem } from "../../work-items/store.js";

/**
 * A scoped session reads a decision on a Todo in its own department as an agent: the operator's wire, but it can never
 * answer, so it never carries `canAnswer: true`.
 */

const NOT_YOURS = { canAnswer: false, reason: "Agents can't answer decisions" };

let workItems: Awaited<ReturnType<typeof startScopedHarness>>["workItems"];
let todo: WorkItem;
let decisionId: string;
let reader: Session;

beforeAll(async () => {
  ({ workItems } = await startScopedHarness());
  todo = workItems.createWorkItem({ title: "decision-reads", department: "side-project", assignee: "side-dev", status: "executing" });
  const asker = await sessionOf("side-dev");
  workItems.linkSession(todo.id, asker.id);
  const asked = await as(asker.id)("POST", "/api/decisions", { question: "Which way?", options: [{ label: "Ship it" }, { label: "Hold" }], workItemId: todo.id });
  expect(asked.status).toBe(201);
  expect(asked.body.decision.viewer).toEqual(NOT_YOURS);
  decisionId = asked.body.decision.id;
  expect(workItems.getWorkItem(todo.id)!.status).toBe("blocked");
  reader = await sessionOf("side-qa");
}, 90_000);

describe("another scoped session reading a Todo that waits on a decision", () => {
  it("is told it cannot answer, on the Todo and on its comment", async () => {
    const detail = await as(reader.id)("GET", `/api/work-items/${todo.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.openDecision).toMatchObject({ id: decisionId, state: "open", viewer: NOT_YOURS });
    expect(detail.body.comments.comments.find((c: any) => c.decision).decision.viewer).toEqual(NOT_YOURS);
  });

  it("is told so on a list and on its Needs-you read", async () => {
    const listed = await as(reader.id)("GET", "/api/work-items?status=blocked");
    expect(listed.status).toBe(200);
    expect(listed.body.workItems.find((row: any) => row.id === todo.id).openDecision.viewer).toEqual(NOT_YOURS);
    // The Todo is assigned to side-dev, so it is on a side-dev session's own queue.
    const owner = await sessionOf("side-dev");
    const attention = await as(owner.id)("GET", "/api/work-items?needsAttentionFor=me");
    expect(attention.status).toBe(200);
    const row = attention.body.workItems.find((r: any) => r.id === todo.id);
    expect(row).toBeDefined();
    expect(row.openDecision.viewer).toEqual(NOT_YOURS);
  });
});
