import { beforeAll, describe, expect, it } from "vitest";
import { api, ctx, makeReq, makeRes, operatorHeaders, reg, toolHeaders } from "./helpers/work-items-route-harness.js";

/* An agent told to act only on a label the operator added has to find that out from the Todo it reads. Each change
 * records the labels it left behind and who made it, so the first entry that names a label is the one that added it. */
describe("who added a label, as an agent reads it", () => {
  let agent: Record<string, string>;
  let session: string;

  async function call(method: string, path: string, body: unknown, headers: Record<string, string>) {
    const res = makeRes();
    await api.handleApiRequest(makeReq(method, path, body, headers), res.res, ctx);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  }

  /** The label changes on the Todo, oldest first, read as `get_work_item` reads them. */
  async function changes(id: string): Promise<Array<[actor: string, labels: string[]]>> {
    const { events } = await call("GET", `/api/work-items/${id}`, undefined, agent);
    return events.filter((event: { kind: string }) => event.kind === "label_changed")
      .map((event: { actor: string; detail: { labels: string[] } }) => [event.actor, event.detail.labels]);
  }

  async function create(labels: string[], headers: Record<string, string>): Promise<string> {
    const { workItem } = await call("POST", "/api/work-items", { title: "Labelled", ...(labels.length > 0 ? { labels } : {}) }, headers);
    return workItem.id;
  }

  /** A Todo the agent is working, which is what lets it change the labels at all. */
  async function assigned(labels: string[]): Promise<string> {
    const id = await create(labels, operatorHeaders);
    await call("POST", `/api/work-items/${id}/assign`, { assignee: "platform-worker" }, operatorHeaders);
    return id;
  }

  beforeAll(async () => {
    session = reg.createSession({ engine: "codex", source: "web", sourceRef: "label-history", employee: "platform-worker" }).id;
    agent = toolHeaders(session);
    for (const name of ["auto-merge", "ui"]) await call("POST", "/api/labels", { name }, operatorHeaders);
  });

  it("names the operator or the agent when the label is set as the Todo is created", async () => {
    expect(await changes(await create(["auto-merge"], operatorHeaders))).toEqual([["operator", ["auto-merge"]]]);
    expect(await changes(await create(["auto-merge"], agent))).toEqual([[`session:${session}`, ["auto-merge"]]]);
  });

  it("names them when it is added later, and keeps a later change to another label apart", async () => {
    const byOperator = await assigned([]);
    await call("PUT", `/api/work-items/${byOperator}/labels`, { add: ["auto-merge"] }, operatorHeaders);
    await call("PUT", `/api/work-items/${byOperator}/labels`, { add: ["ui"] }, agent);
    expect(await changes(byOperator)).toEqual([["operator", ["auto-merge"]], [`session:${session}`, ["auto-merge", "ui"]]]);

    const byAgent = await assigned(["ui"]);
    await call("PUT", `/api/work-items/${byAgent}/labels`, { add: ["auto-merge"] }, agent);
    expect(await changes(byAgent)).toEqual([["operator", ["ui"]], [`session:${session}`, ["auto-merge", "ui"]]]);
  });
});
