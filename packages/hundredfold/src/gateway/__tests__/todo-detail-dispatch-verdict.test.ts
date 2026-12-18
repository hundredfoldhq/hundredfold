import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, startRouteHarness, stopRouteHarness, type WorkItems } from "./todo-route-harness.js";

/**
 * `GET /api/work-items/:id` carries the Dispatch verdict, so the Todo page draws Dispatch with the Todo instead of
 * after the session tree (a whole-table read). It must be the verdict the tree route and `POST /dispatch` agree on.
 */

let workItems: WorkItems;

beforeAll(async () => { ({ workItems } = await startRouteHarness()); });
afterAll(stopRouteHarness);

describe("GET /api/work-items/:id dispatch verdict", () => {
  it("says Dispatch would start a backlog Todo, as the session tree does", async () => {
    const item = workItems.createWorkItem({ title: "dispatchable", source: "human" });

    const detail = await call("GET", `/api/work-items/${item.id}`);
    const tree = await call("GET", `/api/work-items/${item.id}/sessions?tree=1`);

    expect(detail.status).toBe(200);
    expect(detail.body.dispatch).toEqual({ allowed: true });
    expect(detail.body.dispatch).toEqual(tree.body.dispatch);
  });

  it("says why Dispatch would refuse a finished Todo, as the session tree does", async () => {
    const item = workItems.createWorkItem({ title: "finished", source: "human" });
    expect((await call("POST", `/api/work-items/${item.id}/status`, { status: "done" })).status).toBe(200);

    const detail = await call("GET", `/api/work-items/${item.id}`);
    const tree = await call("GET", `/api/work-items/${item.id}/sessions?tree=1`);

    expect(detail.body.dispatch).toMatchObject({ allowed: false, code: expect.any(String), reason: expect.any(String) });
    expect(detail.body.dispatch).toEqual(tree.body.dispatch);
  });
});
