import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getComment } from "../../work-items/comments.js";
import { loadMentionHarness, mentionTestHome } from "./todo-mentions-harness.js";

/**
 * G6: a Todo comment written by a session below a child the woken session detached
 * from does not wake it, as a mention (path 13) or as a reply (path 14). The comment
 * stays on the Todo. The real comment route, routing and outbox; only the HTTP hop
 * from the outbox to the message route is stood in for.
 */
mentionTestHome("hundredfold-detach-comment-routing-");

const delivered = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: async (id: string) => {
    delivered.push(id);
    return "accepted" as const;
  },
}));

let h: Awaited<ReturnType<typeof loadMentionHarness>>;
let detachments: typeof import("../../sessions/detachments.js");
beforeAll(async () => {
  h = await loadMentionHarness();
  detachments = await import("../../sessions/detachments.js");
});
beforeEach(() => {
  delivered.length = 0;
});

const suppressedOf = (parentId: string, childId: string) => detachments.activeDetachment(parentId, childId)?.suppressed;

/** A `bravo` session that reports to `parentId`. */
const childOf = (parentId: string) =>
  h.registry.createSession({ engine: "codex", source: "web", sourceRef: `child:${crypto.randomUUID()}`, employee: "bravo", connector: "web", parentSessionId: parentId });

/** `alpha`'s session working the Todo, and a child of it (`bravo`) that is detached from, plus an attached sibling child. */
function tree(title: string) {
  const item = h.store.createWorkItem({ title, status: "executing", assignee: "alpha" });
  const parent = h.executing(item.id, "alpha");
  const child = childOf(parent.id);
  const sibling = childOf(parent.id);
  detachments.detach(parent.id, child.id, "operator");
  return { item, parent, child, sibling };
}

describe("G6: a mention", () => {
  it("does not wake the session the mentioning child's parent detached from, and the comment stays", async () => {
    const { item, parent, child, sibling } = tree("mention gate");

    const silenced = await h.comment(item.id, "@alpha heads up from the detached child", { as: child.id });
    expect(h.deliveriesTo(parent.id, "todo-mention")).toEqual([]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);
    expect(getComment(silenced.id)).toMatchObject({ workItemId: item.id, body: "@alpha heads up from the detached child", deletedAt: null });
    expect(h.sessionsOf(item.id, "alpha")).toHaveLength(1);

    await h.comment(item.id, "@alpha heads up from the attached sibling", { as: sibling.id });
    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(1);
  });

  it("still wakes it for the operator's own mention", async () => {
    const { item, parent } = tree("operator mention");
    await h.comment(item.id, "@alpha operator here");
    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(1);
  });

  it("covers the owning session that created the Todo, the first place a mention is delivered", async () => {
    const parent = h.employeeSession("alpha");
    const child = childOf(parent.id);
    const item = h.store.createWorkItem({ title: "owner gate", source: "session", sourceRef: `session:${parent.id}:${crypto.randomUUID()}` });
    detachments.detach(parent.id, child.id, "operator");

    await h.comment(item.id, "@alpha from the detached child", { as: child.id });

    expect(h.deliveriesTo(parent.id, "todo-mention")).toEqual([]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);
    expect(h.sessionsOf(item.id, "alpha")).toHaveLength(0);
  });

  it("wakes it again once the child is re-attached", async () => {
    const { item, parent, child } = tree("reattached mention");
    detachments.reattach(parent.id, child.id, "operator");
    await h.comment(item.id, "@alpha back again", { as: child.id });
    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(1);
  });
});

describe("G6: a reply to the parent's comment", () => {
  it("does not wake the parent when the detached child replies, and delivers a sibling's reply", async () => {
    const { item, parent, child, sibling } = tree("reply gate");
    const root = await h.comment(item.id, "question for the children", { as: parent.id });

    await h.comment(item.id, "answer from the detached child", { as: child.id, parentCommentId: root.id });
    expect(h.deliveriesTo(parent.id, "todo-agent-reply")).toEqual([]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);

    await h.comment(item.id, "answer from the sibling", { as: sibling.id, parentCommentId: root.id });
    expect(h.deliveriesTo(parent.id, "todo-agent-reply")).toHaveLength(1);
  });

  it("counts one comment that both mentions the parent's employee and replies to it once", async () => {
    const { item, parent, child } = tree("mention and reply");
    const root = await h.comment(item.id, "question", { as: parent.id });

    await h.comment(item.id, "@alpha answer", { as: child.id, parentCommentId: root.id });
    expect(h.deliveriesTo(parent.id, "todo-mention")).toEqual([]);
    expect(h.deliveriesTo(parent.id, "todo-agent-reply")).toEqual([]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);

    await h.comment(item.id, "@alpha again, @alpha twice", { as: child.id });
    expect(suppressedOf(parent.id, child.id)).toBe(2);
  });

  it("still delivers the operator's reply", async () => {
    const { item, parent } = tree("operator reply");
    const root = await h.comment(item.id, "question", { as: parent.id });
    await h.comment(item.id, "operator answers", { parentCommentId: root.id });
    expect(h.deliveriesTo(parent.id, "todo-reply")).toHaveLength(1);
  });
});

describe("G6: a comment by a session below a detached child's Todo, which no reporting chain connects to it", () => {
  /**
   * `alpha`'s session owns a plan and detached from its child `bravo`, which executes a step of it. A session the
   * Dispatcher started on a Todo below that step reports to nobody, so no session chain reaches the detached child.
   */
  function dispatcherBelowDetachedChild(ownedBy: "creator" | "none") {
    const parent = h.employeeSession("alpha");
    const child = childOf(parent.id);
    const step = h.store.createWorkItem({ title: "step", status: "executing", assignee: "bravo", source: "human" });
    h.store.linkSession(step.id, child.id, null, "execute");
    const below = h.store.createWorkItem({
      title: "below the step", status: "executing", assignee: "worker", parentId: step.id,
      ...(ownedBy === "creator" ? { source: "session" as const, sourceRef: `session:${parent.id}:${crypto.randomUUID()}` } : { source: "human" as const }),
    });
    const dispatched = h.executing(below.id, "worker");
    detachments.detach(parent.id, child.id, "operator");
    return { parent, child, below, dispatched };
  }

  it("does not wake the session that created the Todo the comment is on, and counts the wake it dropped", async () => {
    const { parent, child, below, dispatched } = dispatcherBelowDetachedChild("creator");

    await h.comment(below.id, "@alpha question from below the detached child", { as: dispatched.id });

    expect(h.deliveriesTo(parent.id, "todo-mention")).toEqual([]);
    expect(suppressedOf(parent.id, child.id)).toBe(1);
  });

  it("still wakes it for a comment by a session below an attached sibling's Todo", async () => {
    const { parent, child, below, dispatched } = dispatcherBelowDetachedChild("creator");
    detachments.reattach(parent.id, child.id, "operator");

    await h.comment(below.id, "@alpha question from below the step", { as: dispatched.id });

    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(1);
  });

  it("does not silence the operator, nor a session that does not work the Todo", async () => {
    const { parent, below } = dispatcherBelowDetachedChild("creator");
    const stranger = h.employeeSession("bravo", "stranger");

    await h.comment(below.id, "@alpha operator asks");
    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(1);
    await h.comment(below.id, "@alpha a stranger asks", { as: stranger.id });
    expect(h.deliveriesTo(parent.id, "todo-mention")).toHaveLength(2);
  });
});
