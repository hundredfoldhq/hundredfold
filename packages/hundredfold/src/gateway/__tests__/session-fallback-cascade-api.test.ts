import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  call, dbModule, emitted, loadApi, makeParent, registry, resetFallbackFixture, unloadApi,
} from "./session-fallback-api-harness.js";

/** PUT /api/sessions/:id { applyToChildren }: a fallback change carried down to the sessions spawned beneath. */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

beforeAll(loadApi);
afterAll(unloadApi);
beforeEach(resetFallbackFixture);

const target = { engine: "codex", model: "gpt-mapped" };

function child(parentSessionId: string, extra: { title?: string } = {}) {
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `web:child-${Math.random()}`, model: "opus", parentSessionId, ...extra,
  });
}
const stored = (id: string) => {
  const s = registry.getSession(id)!;
  return { fallbackMode: s.fallbackMode, fallbackTarget: s.fallbackTarget };
};
const untouched = { fallbackMode: null, fallbackTarget: null };

/** boss -> a -> a1 (grandchild), a2; boss -> b; and a session that is nobody's child. */
function tree() {
  const boss = makeParent(null);
  const a = child(boss.id);
  const a1 = child(a.id);
  const a2 = child(a.id);
  const b = child(boss.id);
  const other = makeParent(null);
  return { boss, a, a1, a2, b, other };
}

describe("PUT /api/sessions/:id { applyToChildren: true }", () => {
  it("writes the mode and target to every descendant at any depth and reports them", async () => {
    const { boss, a, a1, a2, b, other } = tree();
    emitted.length = 0;
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "fallback-children", fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(200);
    const want = { fallbackMode: "fallback-children", fallbackTarget: target };
    for (const s of [boss, a, a1, a2, b]) expect(stored(s.id)).toEqual(want);
    expect(stored(other.id)).toEqual(untouched);
    expect(put.body.cascade.failed).toEqual([]);
    expect(put.body.cascade.changed.map((c: { sessionId: string }) => c.sessionId).sort()).toEqual([a.id, a1.id, a2.id, b.id].sort());
    expect(put.body.fallback).toMatchObject({ mode: "fallback-children", targetSource: "session" });
    // Each written session's chip re-reads itself.
    for (const s of [boss, a, a1, a2, b]) expect(emitted).toContainEqual(["session:updated", { sessionId: s.id }]);
  });

  it("leaves siblings, ancestors and unrelated sessions alone when the change is made below the root", async () => {
    const { boss, a, a1, a2, b } = tree();
    const put = await call("PUT", `/api/sessions/${a.id}`, { fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(200);
    for (const s of [a, a1, a2]) expect(stored(s.id)).toMatchObject({ fallbackTarget: target });
    expect(stored(boss.id)).toEqual(untouched);
    expect(stored(b.id)).toEqual(untouched);
  });

  it("carries only what the request changed: a mode change leaves each child's own target", async () => {
    const { boss, a } = tree();
    registry.updateSession(a.id, { fallbackTarget: { engine: "claude", model: "opus" } });
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(200);
    expect(stored(a.id)).toEqual({ fallbackMode: "auto-resume", fallbackTarget: { engine: "claude", model: "opus" } });
  });

  it("null clears the target on every descendant", async () => {
    const { boss, a, a1 } = tree();
    for (const s of [boss, a, a1]) registry.updateSession(s.id, { fallbackTarget: target });
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: null, applyToChildren: true });
    expect(put.status).toBe(200);
    for (const s of [boss, a, a1]) expect(stored(s.id).fallbackTarget).toBeNull();
  });

  it("with no children changes just the session and reports nothing else", async () => {
    const lone = makeParent(null);
    const put = await call("PUT", `/api/sessions/${lone.id}`, { fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(200);
    expect(put.body.cascade).toEqual({ changed: [], failed: [] });
    expect(stored(lone.id).fallbackTarget).toEqual(target);
  });

  it("does not write an archived child, but reaches the live sessions beneath it", async () => {
    const { boss, a, a1 } = tree();
    registry.updateSession(a.id, { archivedAt: new Date().toISOString() });
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(200);
    expect(stored(a.id)).toEqual(untouched);
    expect(stored(a1.id).fallbackTarget).toEqual(target);
    expect(put.body.cascade.changed.map((c: { sessionId: string }) => c.sessionId)).not.toContain(a.id);
  });

  it("names the employee and title of each changed session", async () => {
    const boss = makeParent(null);
    const kid = child(boss.id, { title: "Review the diff" });
    registry.updateSession(kid.id, { title: "Review the diff" });
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: target, applyToChildren: true });
    expect(put.body.cascade.changed).toEqual([{ sessionId: kid.id, employee: null, title: "Review the diff" }]);
  });
});

describe("applyToChildren validation", () => {
  it.each([["yes"], [1], [null], [[]]])("refuses a non-boolean %j, changing nothing", async (bad) => {
    const { boss, a } = tree();
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: target, applyToChildren: bad });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/applyToChildren must be true or false/);
    expect(stored(boss.id)).toEqual(untouched);
    expect(stored(a.id)).toEqual(untouched);
  });

  it("refuses the flag with no fallback field to apply", async () => {
    const { boss } = tree();
    const put = await call("PUT", `/api/sessions/${boss.id}`, { title: "x", applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/needs a fallbackMode or fallbackTarget/);
    expect(registry.getSession(boss.id)!.title).not.toBe("x");
  });

  it("refuses the flag with an engine change, whose switch answers before any cascade", async () => {
    const { boss, a } = tree();
    const put = await call("PUT", `/api/sessions/${boss.id}`, { engine: "codex", fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/only fallbackMode and fallbackTarget/);
    expect(registry.getSession(boss.id)).toMatchObject({ engine: "claude", fallbackTarget: null });
    expect(stored(a.id)).toEqual(untouched);
  });

  it("without the flag a change stays on its own session and the answer has no cascade", async () => {
    const { boss, a } = tree();
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: target });
    expect(put.status).toBe(200);
    expect(put.body.cascade).toBeUndefined();
    expect(stored(a.id)).toEqual(untouched);
  });
});

describe("an invalid target is refused up front, with no partial writes", () => {
  it("one descendant that may not have the target stops the whole cascade, the session itself included", async () => {
    const { boss, a, a1, b } = tree();
    // A department-scoped session must stay on claude, so a codex target is invalid for it alone.
    dbModule.initDb().prepare("UPDATE sessions SET scope_department = 'ops' WHERE id = ?").run(a1.id);
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "fallback-children", fallbackTarget: target, applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/so nothing was changed/);
    expect(put.body.failed).toEqual([{ sessionId: a1.id, error: expect.stringMatching(/confined to a department/) }]);
    expect(put.body.changed).toEqual([]);
    for (const s of [boss, a, a1, b]) expect(stored(s.id)).toEqual(untouched);
  });

  it("a claude target passes for the scoped one too", async () => {
    const { boss, a1 } = tree();
    dbModule.initDb().prepare("UPDATE sessions SET scope_department = 'ops' WHERE id = ?").run(a1.id);
    const own = { engine: "claude", model: "opus" };
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: own, applyToChildren: true });
    expect(put.status).toBe(200);
    expect(stored(a1.id).fallbackTarget).toEqual(own);
  });

  it("an unknown model is refused for the session itself, as without the flag", async () => {
    const { boss, a } = tree();
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: { engine: "codex", model: "gpt-9" }, applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toMatch(/unknown model "gpt-9"/);
    expect(stored(a.id)).toEqual(untouched);
  });

  it("clearing the target is never refused for a child", async () => {
    const { boss, a1 } = tree();
    dbModule.initDb().prepare("UPDATE sessions SET scope_department = 'ops' WHERE id = ?").run(a1.id);
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: null, applyToChildren: true });
    expect(put.status).toBe(200);
  });
});

describe("a write that fails part way is reported, never silent", () => {
  it("answers 207 naming the session that could not be written and keeps the rest", async () => {
    const { boss, a, b } = tree();
    // A trigger makes one child's row refuse the update, the way a locked or damaged row would.
    const db = dbModule.initDb();
    db.exec(`CREATE TRIGGER refuse_fallback_write BEFORE UPDATE OF fallback_target ON sessions WHEN NEW.id = '${a.id}' BEGIN SELECT RAISE(ABORT, 'row is locked'); END`);
    try {
      const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackTarget: target, applyToChildren: true });
      expect(put.status).toBe(207);
      expect(put.body.cascade.failed).toEqual([{ sessionId: a.id, error: expect.stringMatching(/row is locked/) }]);
      expect(put.body.cascade.changed.map((c: { sessionId: string }) => c.sessionId)).toContain(b.id);
      expect(stored(boss.id).fallbackTarget).toEqual(target);
      expect(stored(a.id)).toEqual(untouched);
      expect(stored(b.id).fallbackTarget).toEqual(target);
    } finally {
      db.exec("DROP TRIGGER refuse_fallback_write");
    }
  });
});

describe("the size cap and loops in the session tree", () => {
  const spawnMany = (parentId: string, count: number) => Array.from({ length: count }, () => child(parentId));

  it("applies to exactly 500 sessions beneath the root", async () => {
    const boss = makeParent(null);
    const kids = spawnMany(boss.id, 500);
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(200);
    expect(put.body.cascade.changed).toHaveLength(500);
    expect(put.body.cascade.failed).toEqual([]);
    expect(stored(kids[0].id).fallbackMode).toBe("auto-resume");
    expect(stored(kids[499].id).fallbackMode).toBe("auto-resume");
  });

  it("refuses a tree of 501 and writes nothing, the requested session included", async () => {
    const boss = makeParent(null);
    const kids = spawnMany(boss.id, 501);
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toContain("more than 500");
    expect(stored(boss.id)).toEqual(untouched);
    expect(stored(kids[0].id)).toEqual(untouched);
    expect(stored(kids[500].id)).toEqual(untouched);
  });

  it("counts the cap across levels, not only within one", async () => {
    const boss = makeParent(null);
    const mid = spawnMany(boss.id, 6);
    for (const m of mid) spawnMany(m.id, 100);
    const put = await call("PUT", `/api/sessions/${boss.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(400);
    expect(put.body.error).toContain("more than 500");
    expect(stored(boss.id)).toEqual(untouched);
  });

  it("walks a parent loop once: each session written and reported a single time", async () => {
    const x = makeParent(null);
    const y = child(x.id);
    dbModule.initDb().prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(y.id, x.id);
    const put = await call("PUT", `/api/sessions/${x.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(200);
    expect(put.body.cascade.changed.map((c: { sessionId: string }) => c.sessionId)).toEqual([y.id]);
    expect(stored(x.id).fallbackMode).toBe("auto-resume");
    expect(stored(y.id).fallbackMode).toBe("auto-resume");
  });

  it("treats a session that is its own parent as having no children", async () => {
    const x = makeParent(null);
    dbModule.initDb().prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(x.id, x.id);
    const put = await call("PUT", `/api/sessions/${x.id}`, { fallbackMode: "auto-resume", applyToChildren: true });
    expect(put.status).toBe(200);
    expect(put.body.cascade.changed).toEqual([]);
    expect(stored(x.id).fallbackMode).toBe("auto-resume");
  });
});

describe("the fallback view's child count", () => {
  it("counts live descendants at any depth, for a single-session read", async () => {
    const { boss, a } = tree();
    const got = await call("GET", `/api/sessions/${boss.id}`);
    expect(got.body.fallback.childSessions).toBe(4);
    expect((await call("GET", `/api/sessions/${a.id}`)).body.fallback.childSessions).toBe(2);
  });

  it("is 0 for a session with none, and leaves archived ones out", async () => {
    const { boss, a, a1, a2, b } = tree();
    for (const s of [a, a1, a2, b]) registry.updateSession(s.id, { archivedAt: new Date().toISOString() });
    expect((await call("GET", `/api/sessions/${boss.id}`)).body.fallback.childSessions).toBe(0);
  });

  it("is left off a preview, where no session exists yet", async () => {
    const preview = await call("GET", "/api/fallback-preview?engine=claude");
    expect(preview.status).toBe(200);
    expect(preview.body.fallback?.childSessions).toBeUndefined();
  });
});
