import { describe, it, expect } from "vitest";
import { transition } from "../../work-items/transitions.js";
import { api, ctx, makeReq, makeRes, operatorHeaders, reg, store, toolHeaders } from "./helpers/work-items-route-harness.js";

/* A cascade closes a whole subtree. The board answers "are you sure" with a
 * dialog; the remote connector has none, so the gateway refuses its first
 * attempt with what would close, and takes the repeat that carries
 * `acceptOverride`. Who may cascade at all is the lane's business and is
 * covered by work-items-route-cascade-close.test.ts. */

let n = 0;
function connectorHeaders() {
  return toolHeaders(reg.createSession({ engine: "codex", source: "remote-mcp", sourceRef: `remote-mcp:override-${++n}@example.com` }).id);
}

function openTree(label: string) {
  const parent = store.createWorkItem({ title: `${label} parent`, status: "in_review" });
  const mid = store.createWorkItem({ title: `${label} mid`, parentId: parent.id });
  const leaf = store.createWorkItem({ title: `${label} leaf`, parentId: mid.id });
  return { parent, mid, leaf };
}
const statusesOf = (ids: readonly string[]) => ids.map((id) => store.getWorkItem(id)!.status);

async function call(method: "POST" | "PUT", path: string, body: Record<string, unknown>, headers: Record<string, string>) {
  const cap = makeRes();
  await api.handleApiRequest(makeReq(method, path, body, headers), cap.res, ctx);
  return cap;
}
const setStatus = (id: string, body: Record<string, unknown>, headers: Record<string, string>) =>
  call("POST", `/api/work-items/${id}/status`, { status: "done", ...body }, headers);
const archive = (id: string, body: Record<string, unknown>, headers: Record<string, string>) =>
  call("POST", `/api/work-items/${id}/archive`, body, headers);

describe("a connector's cascade close", () => {
  it("is refused without acceptOverride, naming the count and the sub-Todos, and changes nothing", async () => {
    const { parent, mid, leaf } = openTree("Refused");
    const cap = await setStatus(parent.id, { cascade: true }, connectorHeaders());

    expect(cap.status).toBe(409);
    expect(cap.body.error).toContain("2 open sub-Todos");
    expect(cap.body.error).toContain(`${mid.id}, ${leaf.id}`);
    expect(cap.body.error).toContain("acceptOverride: true");
    expect(statusesOf([parent.id, mid.id, leaf.id])).toEqual(["in_review", "backlog", "backlog"]);
  });

  it("closes the whole tree on the repeat that carries acceptOverride", async () => {
    const { parent, mid, leaf } = openTree("Accepted");
    const cap = await setStatus(parent.id, { cascade: true, acceptOverride: true }, connectorHeaders());

    expect(cap.status).toBe(200);
    expect(statusesOf([parent.id, mid.id, leaf.id])).toEqual(["done", "done", "done"]);
  });

  it("does not take acceptOverride alone as a cascade: the roll-up gate still refuses a plain close over open sub-Todos", async () => {
    const { parent, mid } = openTree("No cascade");
    const cap = await setStatus(parent.id, { acceptOverride: true }, connectorHeaders());

    expect(cap.status).toBeGreaterThanOrEqual(400);
    expect(statusesOf([parent.id, mid.id])).toEqual(["in_review", "backlog"]);
  });

  it("needs no extra field when nothing is open below the Todo", async () => {
    const parent = store.createWorkItem({ title: "Closed children parent", status: "in_review" });
    const child = store.createWorkItem({ title: "Closed child", parentId: parent.id, status: "in_review" });
    transition(child.id, "done", "operator", { human: true });

    const withCascade = await setStatus(parent.id, { cascade: true }, connectorHeaders());
    expect(withCascade.status).toBe(200);
    expect(statusesOf([parent.id, child.id])).toEqual(["done", "done"]);

    const lonely = store.createWorkItem({ title: "No children at all", status: "in_review" });
    expect((await setStatus(lonely.id, {}, connectorHeaders())).status).toBe(200);
  });

  it("leaves a non-closing move alone, with or without the field", async () => {
    const { parent } = openTree("Reopen");
    const moved = await setStatus(parent.id, { status: "executing" }, connectorHeaders());
    expect(moved.status).toBe(200);
    expect(store.getWorkItem(parent.id)!.status).toBe("executing");
  });

  it("refuses a non-boolean acceptOverride rather than reading it as truthy", async () => {
    const { parent, mid } = openTree("Loose override");
    const cap = await setStatus(parent.id, { cascade: true, acceptOverride: "yes" }, connectorHeaders());

    expect(cap.status).toBe(400);
    expect(cap.body.error).toBe("acceptOverride must be a boolean");
    expect(statusesOf([parent.id, mid.id])).toEqual(["in_review", "backlog"]);
  });

  it("lists at most ten sub-Todos and counts the rest", async () => {
    const parent = store.createWorkItem({ title: "Wide parent", status: "in_review" });
    const children = Array.from({ length: 12 }, (_, i) => store.createWorkItem({ title: `Wide child ${i}`, parentId: parent.id }));
    const cap = await setStatus(parent.id, { cascade: true }, connectorHeaders());

    expect(cap.status).toBe(409);
    expect(cap.body.error).toContain("12 open sub-Todos");
    expect(cap.body.error).toContain("and 2 more");
    expect(cap.body.error).toContain(children[0].id);
    expect(cap.body.error).not.toContain(children[11].id);
  });

  it("leaves the authority rules where they were: a plain session's cascade is still the operator surface's", async () => {
    const { parent } = openTree("Plain session");
    const plain = toolHeaders(reg.createSession({ engine: "codex", source: "web", sourceRef: `web:override-plain-${++n}`, employee: "platform-worker" }).id);
    const cap = await setStatus(parent.id, { cascade: true, acceptOverride: true }, plain);

    expect(cap.status).toBe(403);
    expect(cap.body.error).toMatch(/operator-surface decision/i);
  });
});

describe("a connector's cascade archive", () => {
  it("is refused without acceptOverride and changes nothing", async () => {
    const { parent, mid, leaf } = openTree("Archive refused");
    const cap = await archive(parent.id, { cascade: true }, connectorHeaders());

    expect(cap.status).toBe(409);
    expect(cap.body.error).toContain("cancelling Todo");
    expect(cap.body.error).toContain("2 open sub-Todos");
    expect(statusesOf([parent.id, mid.id, leaf.id])).toEqual(["in_review", "backlog", "backlog"]);
  });

  it("cancels the tree on the repeat that carries acceptOverride", async () => {
    const { parent, mid, leaf } = openTree("Archive accepted");
    const cap = await archive(parent.id, { cascade: true, acceptOverride: true }, connectorHeaders());

    expect(cap.status).toBe(200);
    expect(statusesOf([parent.id, mid.id, leaf.id])).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  it("archives a Todo with nothing open below it without the field", async () => {
    const lonely = store.createWorkItem({ title: "Archive alone", status: "in_review" });
    const cap = await archive(lonely.id, { cascade: true }, connectorHeaders());
    expect(cap.status).toBe(200);
  });
});

describe("the operator's own board", () => {
  it("is not asked for the field: its confirmation is the dialog", async () => {
    const { parent, mid, leaf } = openTree("Board close");
    const cap = await call("PUT", `/api/work-items/${parent.id}/status`, { status: "done", cascade: true }, operatorHeaders);
    expect(cap.status).toBe(200);
    expect(statusesOf([parent.id, mid.id, leaf.id])).toEqual(["done", "done", "done"]);

    const tree = openTree("Board archive");
    const archived = await archive(tree.parent.id, { cascade: true }, operatorHeaders);
    expect(archived.status).toBe(200);
    expect(statusesOf([tree.parent.id, tree.mid.id, tree.leaf.id])).toEqual(["cancelled", "cancelled", "cancelled"]);
  });
});
