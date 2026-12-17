import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-compact-closed-at-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Store = typeof import("../store.js");
type Transitions = typeof import("../transitions.js");
type Payload = typeof import("../../gateway/work-item-payload.js");

let store: Store;
let tr: Transitions;
let payload: Payload;

beforeAll(async () => {
  store = await import("../store.js");
  tr = await import("../transitions.js");
  payload = await import("../../gateway/work-item-payload.js");
});

describe("compact work item closedAt", () => {
  it("carries the close time of a closed Todo, which a later comment does not move", () => {
    const item = store.createWorkItem({ title: "to close" });
    tr.transition(item.id, "done", "operator", { human: true });
    const closed = store.getWorkItem(item.id)!;
    expect(closed.closedAt).toBeTruthy();
    // A note on a closed Todo bumps its updatedAt; the close time stays.
    store.appendWorkItemEvent({ workItemId: item.id, kind: "note", actor: "operator", detail: { body: "late note" } });
    const after = store.getWorkItem(item.id)!;
    expect(after.updatedAt).not.toBe(closed.updatedAt);
    expect(payload.compactWorkItem(after).closedAt).toBe(closed.closedAt);
  });

  it("leaves it off an open Todo", () => {
    const item = store.createWorkItem({ title: "still open" });
    expect(payload.compactWorkItem(store.getWorkItem(item.id)!)).not.toHaveProperty("closedAt");
  });
});
