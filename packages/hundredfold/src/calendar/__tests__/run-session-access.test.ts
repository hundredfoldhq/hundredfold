import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy, makePrivate, markSession } from "./private-boards-fixture.js";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { READ_RULES } from "../../gateway/private-read-rules.js";
import type { Reader } from "../privacy/readable.js";
import { saveGrants } from "../../work-grants/gateway-store.js";
import type { GrantRow } from "../../work-grants/types.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar is held, and its turn runs on a version of the engine that passed the check (sessions/held):
// these tests are about who may read it, so the version they run on has passed.
vi.mock("../../engines/engine-version.js", () => ({ readEngineVersion: () => "1.0.0" }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * Plan call C38: a scheduler run on a member's calendar is read by that member and by the run itself. Everyone else,
 * the instance's owner included, is answered as for a session that does not exist, whichever boards the run touched.
 */

const RULES = "Zebrafish therapy is never to be moved";
const BUSY = "Pelican appointment";
const TODO = "Walrus report";
const leaked = (body: unknown): string[] => ["ebrafish", "elican", "alrus"].filter((word) => JSON.stringify(body ?? null).includes(word));
const UNKNOWN = "11111111-1111-4111-8111-111111111111";

let h: RunsHarness;
let member: string;
let other: string;
let boss: string;
let employee: Record<string, string>;
/** Every frame an operator socket was sent while a run was started, as the gateway's broadcast would send it. */
let frames: string[] = [];

const person = (...slots: string[]): Reader => ({ kind: "person", slots });
const session = (sessionId: string): Reader => ({ kind: "session", sessionId, employee: h.registry.getSession(sessionId)?.employee ?? null });

async function canRead(reader: Reader, sessionId: string): Promise<boolean> {
  const { Visibility } = await import("../privacy/readable.js");
  const { canReadSession } = await import("../privacy/session-access.js");
  return canReadSession(new Visibility(h.db, reader), h.registry.getSession(sessionId)!);
}

beforeAll(async () => {
  const { gatewaySpawn } = await import("../runs/session.js");
  const { context } = await import("../../gateway/__tests__/todo-route-harness.js");
  const { operatorMessages } = await import("../privacy/feed.js");
  h = await startRuns({ spawn: (input) => gatewaySpawn(context)(input) });
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "1.0.0", "passed");
  (context as { emit: unknown }).emit = (event: Parameters<typeof operatorMessages>[1], payload: unknown) => {
    const sent = operatorMessages(() => h.db, event, payload)(() => person("@operator"));
    if (sent) frames.push(sent);
  };
  const { WorkGrantsService } = await import("../../work-grants/service.js");
  context.workGrants = new WorkGrantsService({
    db: h.db, config: () => ({ workGrants: { enabled: true, hosts: { local: { backend: "enforced" } } } }), employees: () => [],
    busy: () => [], title: () => null, todoOf: () => null, call: { sync: vi.fn(), check: vi.fn(), cancel: vi.fn() }, changed: () => {}, warn: () => {},
  });
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  [member, other, boss] = [`user:${user("rae", "member")}`, `user:${user("sam", "member")}`, `user:${user("olive", "owner")}`];
  upsertGrant(h.db, { userId: member.slice("user:".length), department: "platform", role: "collaborator", grantedBy: "@operator" });
  employee = await asSession(newSession("route-worker"));
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  // A run's row goes with its session here only: the gateway deletes neither for the other.
  const past = h.db.prepare("SELECT session_id FROM calendar_runs WHERE session_id IS NOT NULL").pluck().all() as string[];
  h.registry.deleteSessions(past);
  emptyRuns(h);
  // A grant of a run deleted here would name no session, and so be anyone's to read.
  h.db.prepare("DELETE FROM work_grants").run();
});

const newSession = (name: string | null): string =>
  h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(name ? { employee: name } : {}) } as never).id;

/** A calendar with the owner's rules, a busy block and one Todo on an open board. */
async function setUp(owner: string): Promise<string> {
  const { updateOwnerSettings } = await import("../store.js");
  const { commitChangeSet } = await import("../changes.js");
  const { newId, writeBusy } = await import("../placement-store.js");
  const { configPathOf } = await import("../config-path.js");
  if (owner !== "@operator") updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(path.join(home, configPathOf(owner)), `${RULES}\n`);
  commitChangeSet(h.db, owner, { actor: owner, source: "web" }, (set) => writeBusy(h.db, set, {
    id: newId("busy"), owner, title: BUSY, start: at(MONDAY, "12:00"), end: at(MONDAY, "13:00"), allDay: false, repeat: null,
    bufferBeforeMin: 0, bufferAfterMin: 0, createdBy: owner, reason: "",
  } as never));
  const id = await planned(TODO, { estimateMin: 60 }, { department: "platform" });
  if (owner !== "@operator") {
    const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: version }), 200);
  }
  await settle();
  return id;
}

/** Start a run through the gateway's own spawn, and give it the turn its engine would have had. */
async function start(owner: string, heard = true): Promise<string> {
  frames = [];
  const result = await h.runs.fire(owner, "manual");
  if (!result || !("runId" in result)) throw new Error(`no run started: ${JSON.stringify(result)}`);
  const id = h.db.prepare("SELECT session_id FROM calendar_runs WHERE id = ?").pluck().get(result.runId) as string;
  if (heard) {
    const told = await contextOf(id);
    expect(leaked(told)).toEqual(["elican", "alrus"]);
    h.registry.insertMessage(id, "assistant", JSON.stringify(told));
  }
  h.registry.pinChat(id);
  return id;
}

/** The three reproductions: the Todo on an open board, a personal board the run did not read, and a run that heard nothing. */
const CASES = [
  ["whose only Todo is on an open board", async () => { await setUp(member); return start(member); }],
  ["with a Todo on their personal board that is not planned", async () => {
    await setUp(member);
    await createTodo({ title: "Walrus diary", department: "home" });
    makePrivate(h.db, "home", { personalOwner: member, changedBy: member });
    return start(member);
  }],
  ["whose run stopped before it read the calendar", async () => { await setUp(member); return start(member, false); }],
] as const;

let grants = 0;

/** A waiting and an ended grant of one session, which between them both work grant routes hand out. */
function seedGrants(sessionId: string, command: string): void {
  const now = Date.now();
  const grant = (state: "queued" | "finished"): GrantRow => {
    const seq = ++grants;
    const ran = state === "finished" ? now - 500 : null;
    return {
      id: String(seq).padStart(16, "0"), seq, gateway: "ffffffff", session: sessionId, employee: null, todo: null, cwd: "/work", command,
      requestKey: String(seq), cpusAsked: 1, cpus: null, backend: "enforced", state, askedAt: now - 1000, seenAt: now, startedAt: ran,
      endedAt: ran, exitCode: null, cpuMs: null, reason: null, callerPid: 1, callerStart: "1", unit: null, bootId: null, revision: 1,
    };
  };
  saveGrants(h.db, "local", [grant("queued"), grant("finished")]);
}

/* ── The surfaces ───────────────────────────────────────────────────────────── */

const serves = (rule: string): string[] => Object.entries(READ_RULES).filter(([route, held]) => held === rule && !route.endsWith("*")).map(([route]) => route);
/** Every route about one session, whatever its method: reads and writes alike. */
const ABOUT_ONE = Object.keys(READ_RULES).filter((route) => route.startsWith("/api/sessions/:id") && !route.endsWith("*"));
const fill = (route: string, id: string): string => route.replace(":id", id).replace(":mode", "read").replace(/:\w+/g, "x") + (route.includes(":mode") ? "?path=/etc/hostname" : "");

/** How each list, search and log is asked for sessions. One added to the inventory without a line here fails below. */
const PROBES: Readonly<Record<string, (id: string) => string[]>> = {
  "/api/sessions": (id) => ["", "?limit=0", "?pinned=1", "?q=alrus", "?q=ebrafish", "?group=__direct__", `?idPrefix=${id.slice(0, 8)}`].map((query) => `/api/sessions${query}`),
  "/api/search/sessions": (id) => ["text=Calendar", `text=${id}`, "source=calendar", "engine=claude"].map((query) => `/api/search/sessions?${query}`),
  "/api/search/messages": (id) => ["q=Zebrafish", "q=Walrus", `q=Zebrafish&sessionId=${id}`].map((query) => `/api/search/messages?${query}`),
  "/api/engine-limits": () => ["/api/engine-limits"],
  "/api/auto-dispatch/sessions": () => ["/api/auto-dispatch/sessions"],
  "/api/auto-dispatch": () => ["/api/auto-dispatch/usage"],
  "/api/board-walk": () => ["/api/board-walk"],
  "/api/board-walk/ticks": () => ["/api/board-walk/ticks"],
  "/api/callback-deliveries/dead-letter": () => ["/api/callback-deliveries/dead-letter"],
  "/api/cron/:id/runs": () => ["/api/cron/calendar/runs"],
  "/api/cron/series": () => ["/api/cron/series"],
  "/api/hooks/runs": () => ["/api/hooks/runs"],
  "/api/hooks/runs/": () => ["/api/hooks/runs"],
  "/api/hooks/runs/:id": () => ["/api/hooks/runs/x"],
  "/api/work-grants": (id) => {
    seedGrants(id, "report Walrus");
    return ["/api/work-grants"];
  },
  "/api/work-grants/history": () => ["/api/work-grants/history?range=1h"],
};
const OTHERS = ["/api/search/global?q=Calendar", "/api/search/global?q=Scheduler&scope=session", "/api/cost/report", "/api/cost/report?groupBy=day", `/api/usage/analytics?from=${new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}&tz=UTC`, "/api/status", "/api/logs?n=1000"];

const listsOf = (id: string): string[] => [...Object.values(PROBES).flatMap((probe) => probe(id)), ...OTHERS];

describe("the surfaces that hand out a session", () => {
  it("are each asked here: a new list, search or log needs a probe", () => {
    expect([...serves("session-list"), ...serves("pruned")].filter((route) => !PROBES[route])).toEqual([]);
    expect(serves("session-gate").filter((route) => route !== "/api/sessions/" && !ABOUT_ONE.includes(route))).toEqual([]);
    expect(ABOUT_ONE.length).toBeGreaterThan(20);
  });

  it("have work grants to serve, so that their probes can find one", async () => {
    const id = newSession("route-worker");
    seedGrants(id, "report marker");
    for (const url of ["/api/work-grants", "/api/work-grants/history?range=1h"]) {
      expect(JSON.stringify((await call("GET", url)).body), url).toContain(id);
    }
  });
});

/** Who may not read a member's run: the operator and an employee, as HTTP callers. */
const REFUSED = [["the operator", () => ({})], ["an unrelated agent", () => employee]] as const;

describe.each(CASES)("a run on the calendar of a member %s", (_case, startCase) => {
  describe.each(REFUSED)("to %s", (who, headers) => {
    it("every route about a session answers as for no session at all, whatever the method", async () => {
      const id = await startCase();
      for (const [route, method] of ABOUT_ONE.flatMap((each) => ["GET", "POST", "PUT", "PATCH", "DELETE"].map((verb) => [each, verb] as const))) {
        if (method === "POST" && route.endsWith("/stop") && who === "the operator") continue;
        const ask = (session: string) => call(method, fill(route, session), method === "GET" ? undefined : { message: "hi", title: "x" }, headers());
        const [run, unknown] = [await ask(id), await ask(UNKNOWN)];
        expect.soft([method, route, run.status, run.body]).toEqual([method, route, unknown.status, unknown.body]);
      }
      expect(h.registry.getSession(id)).toBeDefined();
    });

    it("no list, search or log names it or carries its words", async () => {
      const id = await startCase();
      for (const url of listsOf(id)) {
        const reply = await call("GET", url, undefined, headers());
        const text = JSON.stringify(reply.body ?? null);
        expect.soft([url, text.includes(id), leaked({ ...reply.body, query: null })]).toEqual([url, false, []]);
      }
    });
  });

  it("no operator socket hears of it, from the moment it is created to its deletion", async () => {
    const id = await startCase();
    expect(frames.filter((frame) => frame.includes(id) || leaked(frame).length > 0)).toEqual([]);
    const { operatorMessages } = await import("../privacy/feed.js");
    const frame = (reader: Reader) => operatorMessages(() => h.db, "session:delta", { sessionId: id, type: "text", content: RULES })(() => reader);
    expect([frame(person("@operator")), frame(person(other)), frame({ kind: "nobody" })]).toEqual([null, null, null]);
    expect(frame(person(member))).toContain(RULES);
    h.registry.deleteSession(id);
    expect(frame(person("@operator"))).toBeNull();
  });

  it("opens no stream of it but the member's", async () => {
    const id = await startCase();
    const { hidesSessionSocket } = await import("../../gateway/private-session-gate.js");
    for (const url of [`/ws/pty/${id}`, `/ws/voice/${id}`]) {
      expect([person("@operator"), person(boss, "@operator"), person(other), person(member)].map((reader) => hidesSessionSocket(url, () => reader)))
        .toEqual([true, true, true, false]);
    }
  });

  it("is read by the member and by itself alone", async () => {
    const id = await startCase();
    const { recordRequester } = await import("../privacy/requesters.js");
    const acting = newSession("route-worker");
    recordRequester(h.db, acting, { person: member, source: "started", scopeBoard: null });
    const session = (sessionId: string): Reader => ({ kind: "session", sessionId, employee: h.registry.getSession(sessionId)?.employee ?? null });
    const readers: Reader[] = [person("@operator"), person(boss, "@operator"), person(other), person(), { kind: "nobody" }, session(acting)];
    expect(await Promise.all(readers.map((reader) => canRead(reader, id)))).toEqual(readers.map(() => false));
    expect([await canRead(person(member), id), await canRead(session(id), id)]).toEqual([true, true]);
    expect((await call("GET", `/api/sessions/${id}`, undefined, await asSession(id))).status).toBe(200);
  });
});

describe("a member's run", () => {
  it("belongs to the calendar's row before anything of it is stored or sent", async () => {
    await setUp(member);
    const seen: Array<{ owner: unknown; messages: number }> = [];
    const { context } = await import("../../gateway/__tests__/todo-route-harness.js");
    const emit = context.emit as (event: string, payload: unknown) => void;
    (context as { emit: unknown }).emit = (event: string, payload: { sessionId?: string }) => {
      if (payload.sessionId) {
        seen.push({
          owner: h.db.prepare("SELECT owner FROM calendar_runs WHERE session_id = ?").pluck().get(payload.sessionId),
          messages: h.registry.getMessages(payload.sessionId).length,
        });
      }
      emit(event, payload);
    };
    try {
      await start(member, false);
    } finally {
      (context as { emit: unknown }).emit = emit;
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((frame) => frame.owner === member)).toBe(true);
  });

  it("stays theirs alone once it has ended, with the calendar off, and when their account is gone", async () => {
    await setUp(member);
    const id = await start(member);
    await submitAs(id, { changes: [], summary: "Left as it was." });
    const refused = async () => (await call("GET", `/api/sessions/${id}/messages`)).status;
    expect(await refused()).toBe(404);
    const { settings } = await import("./runs-harness.js");
    settings.calendar = { ...settings.calendar, enabled: false };
    expect(await refused()).toBe(404);
    const { createUser, deleteUser } = await import("../../accounts/users.js");
    const leaver = createUser(h.db, { email: "lee@example.test", displayName: "lee", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    h.db.prepare("UPDATE calendar_runs SET owner = ? WHERE session_id = ?").run(`user:${leaver.id}`, id);
    deleteUser(h.db, leaver.id);
    expect(await refused()).toBe(404);
  });

  it("is opened to nobody by the deletion of an account with a run in progress", async () => {
    const { createUser, deleteUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const leaver = createUser(h.db, { email: "kit@example.test", displayName: "kit", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(h.db, { userId: leaver.id, department: "platform", role: "collaborator", grantedBy: "@operator" });
    const owner = `user:${leaver.id}`;
    await setUp(owner);
    const id = await start(owner);
    deleteUser(h.db, leaver.id);
    h.runs.forget(owner);
    expect(h.stopped).toEqual([id]);
    expect(h.db.prepare("SELECT owner, status FROM calendar_runs WHERE session_id = ?").get(id)).toEqual({ owner, status: "interrupted" });
    for (const headers of [{}, employee]) {
      for (const route of ABOUT_ONE) {
        const [run, unknown] = [await call("GET", fill(route, id), undefined, headers), await call("GET", fill(route, UNKNOWN), undefined, headers)];
        expect.soft([route, run.status, run.body]).toEqual([route, unknown.status, unknown.body]);
      }
      for (const url of listsOf(id)) {
        const { body } = await call("GET", url, undefined, headers);
        expect.soft([url, JSON.stringify(body ?? null).includes(id), leaked({ ...body, query: null })]).toEqual([url, false, []]);
      }
    }
    expect(frames.filter((frame) => frame.includes(id))).toEqual([]);
    expect([await canRead(person("@operator"), id), await canRead(person(other), id)]).toEqual([false, false]);
  });

  it("is copied by nobody: a copy would be no run's session, and open to all", async () => {
    await setUp(member);
    const id = await start(member);
    const { hidePrivateSession } = await import("../../gateway/private-session-gate.js");
    const { Visibility } = await import("../privacy/readable.js");
    const reaches = (method: string, suffix: string) => {
      const url = new URL(`http://x/api/sessions/${id}${suffix}`);
      hidePrivateSession({ method, pathname: url.pathname, url }, () => new Visibility(h.db, person(member)));
      return url.pathname.includes(id);
    };
    expect([reaches("GET", ""), reaches("PATCH", ""), reaches("POST", "/message"), reaches("POST", "/duplicate")]).toEqual([true, true, true, false]);
  });

  it("is told by the gateway's row, not by what the session is called", async () => {
    await setUp(member);
    const id = await start(member);
    h.db.prepare("UPDATE sessions SET source = 'web', source_ref = 'web:1', session_key = 'web:1' WHERE id = ?").run(id);
    expect(await canRead(person("@operator"), id)).toBe(false);
    const claims = h.registry.createSession({ engine: "codex", source: "calendar", sourceRef: "calendar-run:run_x" } as never).id;
    expect(await canRead(person("@operator"), claims)).toBe(true);
  });

  it("carries nothing of theirs in its title or excerpt", async () => {
    await setUp(member);
    const session = h.registry.getSession(await start(member))!;
    expect([session.title, session.promptExcerpt]).toEqual(["Calendar run (manual)", "Calendar run (manual)"]);
  });

  it("is stopped by the operator, who is told nothing of what it holds, and by no agent", async () => {
    await setUp(member);
    const id = await start(member);
    expect((await call("POST", `/api/sessions/${id}/stop`, {}, employee)).status).toBe(404);
    const stopped = await call("POST", `/api/sessions/${id}/stop`, {});
    expect([stopped.status, Object.keys(stopped.body).sort(), leaked(stopped.body)])
      .toEqual([200, ["cancelledMessages", "endingBackgroundTasks", "noop", "processLeftRunning", "runningBackgroundTasks", "sessionId", "status", "wasRunning"], []]);
    expect(h.registry.getSession(id)!.status).toBe("interrupted");
  });

  it("is still stopped at its deadline by the gateway", async () => {
    h.context.getConfig().calendar!.runs = { deadlineMin: 1 };
    await setUp(member);
    const id = await start(member, false);
    vi.setSystemTime(new Date(at(MONDAY, "08:02")));
    await call("POST", "/api/calendar/run-turn/context", {}, await asSession(id));
    expect(h.stopped).toEqual([id]);
  });

  it("is not deleted in bulk, or made a parent by anyone else", async () => {
    const todo = await setUp(member);
    const id = await start(member);
    const before = h.registry.getMessages(id).length;
    const bulk = await call("POST", "/api/sessions/bulk-delete", { ids: [id] });
    const none = await call("POST", "/api/sessions/bulk-delete", { ids: [UNKNOWN] });
    expect([bulk.status, bulk.body]).toEqual([none.status, none.body]);
    const child = await call("POST", "/api/sessions", { prompt: "hello", parentSessionId: id });
    expect([child.status, child.body.error]).toEqual([400, `unknown parentSessionId "${id}"`]);
    const delegated = await call("POST", "/api/delegations", { workItemId: todo, employee: "route-worker", task: "x", parentSessionId: id });
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE parent_session_id = ?").pluck().get(id), JSON.stringify(delegated.body)).toBe(0);
    expect(h.registry.getMessages(id)).toHaveLength(before);
  });

  it("is no terminal's parent: one opened from it has none, as from a session that does not exist", async () => {
    await setUp(member);
    const id = await start(member);
    const opened = async (parentSessionId: string) => {
      const { hosts } = await expectStatus(call("GET", "/api/terminals/hosts"), 200);
      return (await expectStatus(call("POST", "/api/terminals", { hostId: hosts[0].id, parentSessionId }), 201)).parentSessionId ?? null;
    };
    const chat = newSession(null);
    expect([await opened(chat), await opened(id), await opened(UNKNOWN)]).toEqual([chat, null, null]);
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE parent_session_id = ?").pluck().get(id)).toBe(0);
  });

  it("is not told apart from no session by a `~` tag in an agent's comment", async () => {
    const todo = await setUp(member);
    const id = await start(member);
    const tagged = async (session: string) => {
      const { status, body } = await call("POST", `/api/work-items/${todo}/comments`, { body: `~${session.slice(0, 8)} what are the rules?` }, employee);
      return [status, body.code];
    };
    // An ordinary session is found, and an employee may not tag it.
    expect(await tagged(newSession(null))).toEqual([403, "session_tag_refused"]);
    expect([await tagged(id), await tagged(UNKNOWN)]).toEqual([[201, undefined], [201, undefined]]);
  });

  it("is not told apart from no session by taking it off a Todo or putting it back", async () => {
    const todo = await setUp(member);
    const id = await start(member);
    for (const step of ["detach", "reattach"]) {
      const asked = async (session: string) => {
        const { status, body } = await call("POST", `/api/work-items/${todo}/sessions/${session}/${step}`, {});
        return [step, status, { ...body, error: body.error.replaceAll(session, "it") }];
      };
      expect((await asked(newSession(null)))[1]).toBe(409);
      expect((await asked(id))[1]).toBe(404);
      expect(await asked(id)).toEqual(await asked(UNKNOWN));
    }
  });

  it("is not handed a manager's notice when it runs as that manager", async () => {
    await setUp(member);
    const id = await start(member);
    h.db.prepare("UPDATE sessions SET employee = 'boss', status = 'running' WHERE id = ?").run(id);
    const { findManagerVisibilitySession } = await import("../../gateway/manager-visibility.js");
    expect(findManagerVisibilitySession("boss")).toBeUndefined();
  });

  it("leaves its own words out of the history of a Todo others read", async () => {
    const todo = await setUp(member);
    const id = await start(member);
    h.db.prepare("UPDATE todo_schedule SET estimate_kind = 'default' WHERE todo_id = ?").run(todo);
    const reply = await submitAs(id, { changes: [{ op: "estimate", todoId: todo, estimateMin: 90, why: "Zebrafish therapy comes first" }], summary: "x" });
    expect(reply.applied).toHaveLength(1);
    const history = JSON.stringify(await expectStatus(call("GET", `/api/work-items/${todo}`), 200));
    expect(history).toContain("Estimate changed by the scheduler");
    expect(history).not.toContain("Zebrafish");
  });
});

/** Who may not read the operator's own run (call C86.3): every employee's session, a connector, a person with no `@operator`, a member. */
const STRANGERS = [["an unrelated agent", () => employee]] as const;

describe.each([
  ["whose only Todo is on an open board", async () => { await setUp("@operator"); return start("@operator"); }],
  ["with a Todo on a personal board that is not planned", async () => {
    await setUp("@operator");
    await createTodo({ title: "Walrus diary", department: "home" });
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    return start("@operator");
  }],
  ["that stopped before it read the calendar", async () => { await setUp("@operator"); return start("@operator", false); }],
] as const)("a run on the operator's calendar %s", (_case, startCase) => {
  describe.each(STRANGERS)("to %s", (who, headers) => {
    it("every route about a session answers as for no session at all, whatever the method", async () => {
      const id = await startCase();
      for (const [route, method] of ABOUT_ONE.flatMap((each) => ["GET", "POST", "PUT", "PATCH", "DELETE"].map((verb) => [each, verb] as const))) {
        const ask = (session: string) => call(method, fill(route, session), method === "GET" ? undefined : { message: "hi", title: "x" }, headers());
        const [run, unknown] = [await ask(id), await ask(UNKNOWN)];
        expect.soft([who, method, route, run.status, run.body]).toEqual([who, method, route, unknown.status, unknown.body]);
      }
      expect(h.registry.getSession(id)).toBeDefined();
    });

    it("no list, search or log names it or carries its words", async () => {
      const id = await startCase();
      for (const url of listsOf(id)) {
        const reply = await call("GET", url, undefined, headers());
        const text = JSON.stringify(reply.body ?? null);
        expect.soft([url, text.includes(id), leaked({ ...reply.body, query: null })]).toEqual([url, false, []]);
      }
    });
  });

  it("is read by the operator, on every route and list, and by the run itself", async () => {
    const id = await startCase();
    expect((await call("GET", `/api/sessions/${id}`)).status).toBe(200);
    expect(JSON.stringify((await call("GET", "/api/sessions?limit=0")).body)).toContain(id);
    expect([await canRead(person("@operator"), id), await canRead(person(boss, "@operator"), id), await canRead(session(id), id)]).toEqual([true, true, true]);
  });

  it("is read by no session: not an agent's, one acting for the operator, a connector's or another personal agent's", async () => {
    const id = await startCase();
    const { recordRequester, recordRemoteConnectorRequester } = await import("../privacy/requesters.js");
    const { hiddenSessionIds } = await import("../privacy/session-access.js");
    const { Visibility } = await import("../privacy/readable.js");
    const acting = newSession("route-worker");
    recordRequester(h.db, acting, { person: "@operator", source: "started", scopeBoard: null });
    const anchor = newSession(null);
    recordRemoteConnectorRequester(h.db, anchor, "olive@example.test");
    const readers: Reader[] = [session(acting), session(anchor), session(newSession(null)), { kind: "nobody" }, person(boss), person(member), person()];
    for (const reader of readers) {
      expect([JSON.stringify(reader), await canRead(reader, id), hiddenSessionIds(h.db, new Visibility(h.db, reader)).includes(id)])
        .toEqual([JSON.stringify(reader), false, true]);
    }
  });

  it("is heard by the operator's own socket and by no other: not a second owner's, a member's or one with no account", async () => {
    const id = await startCase();
    const { operatorMessages } = await import("../privacy/feed.js");
    const frame = (reader: Reader) => operatorMessages(() => h.db, "session:delta", { sessionId: id, type: "text", content: RULES })(() => reader);
    expect(frame(person("@operator"))).toContain(RULES);
    expect(frame(person(boss, "@operator"))).toContain(RULES);
    expect([frame(person(boss)), frame(person(member)), frame({ kind: "nobody" })]).toEqual([null, null, null]);
  });

  it("opens no stream of it but the operator's", async () => {
    const id = await startCase();
    const { hidesSessionSocket } = await import("../../gateway/private-session-gate.js");
    for (const url of [`/ws/pty/${id}`, `/ws/voice/${id}`]) {
      expect([person("@operator"), person(boss, "@operator"), person(boss), person(member)].map((reader) => hidesSessionSocket(url, () => reader)))
        .toEqual([false, false, true, true]);
    }
  });

  it("is a past run's too: the row alone decides, with the calendar off, the run over and the session renamed", async () => {
    const id = await startCase();
    await submitAs(id, { changes: [], summary: "Left as it was." });
    const refused = async () => (await call("GET", `/api/sessions/${id}/messages`, undefined, employee)).status;
    expect(await refused()).toBe(404);
    const { settings } = await import("./runs-harness.js");
    settings.calendar = { ...settings.calendar, enabled: false };
    expect(await refused()).toBe(404);
    h.db.prepare("UPDATE sessions SET source = 'web', source_ref = 'web:1', session_key = 'web:1' WHERE id = ?").run(id);
    expect([await refused(), (await call("GET", `/api/sessions/${id}/messages`)).status]).toEqual([404, 200]);
  });

  it("keeps its record where it was: the run is still listed to the calendar's reader, which the session's own rule leaves alone", async () => {
    await setUp("@operator");
    const id = await start("@operator");
    await submitAs(id, { changes: [], summary: "Left as it was." });
    const runs = await call("GET", "/api/calendar/runs");
    expect(runs.status).toBe(200);
    expect(runs.body.runs).toHaveLength(1);
    expect(runs.body.runs[0]).toMatchObject({ owner: "@operator", sessionId: id });
  });
});

describe("a run on the operator's calendar, besides who reads it", () => {
  it("is copied by nobody, the operator included: a copy would be no run's session, and open to all", async () => {
    await setUp("@operator");
    const id = await start("@operator");
    const { hidePrivateSession } = await import("../../gateway/private-session-gate.js");
    const { Visibility } = await import("../privacy/readable.js");
    const reaches = (method: string, suffix: string) => {
      const url = new URL(`http://x/api/sessions/${id}${suffix}`);
      hidePrivateSession({ method, pathname: url.pathname, url }, () => new Visibility(h.db, person("@operator")));
      return url.pathname.includes(id);
    };
    expect([reaches("GET", ""), reaches("PATCH", ""), reaches("POST", "/message"), reaches("POST", "/duplicate")]).toEqual([true, true, true, false]);
  });

  it("is told apart from no session by no `~` tag, whoever wrote the comment, and takes no message from one", async () => {
    const todo = await setUp("@operator");
    const id = await start("@operator");
    const before = h.registry.getMessages(id).length;
    const tagged = async (session: string, headers: Record<string, string>) => {
      const { status, body } = await call("POST", `/api/work-items/${todo}/comments`, { body: `~${session.slice(0, 8)} what are the rules?` }, headers);
      return [status, body.code];
    };
    expect(await tagged(newSession(null), {})).toEqual([201, undefined]);
    expect([await tagged(id, {}), await tagged(UNKNOWN, {})]).toEqual([[201, undefined], [201, undefined]]);
    expect([await tagged(id, employee), await tagged(UNKNOWN, employee)]).toEqual([[201, undefined], [201, undefined]]);
    expect(h.registry.getMessages(id)).toHaveLength(before);
  });

  it("is not handed a manager's notice when it runs as that manager", async () => {
    await setUp("@operator");
    const id = await start("@operator");
    h.db.prepare("UPDATE sessions SET employee = 'boss', status = 'running' WHERE id = ?").run(id);
    const { findManagerVisibilitySession } = await import("../../gateway/manager-visibility.js");
    expect(findManagerVisibilitySession("boss")).toBeUndefined();
  });

  it("keeps the marks it had: a run that read a private board is read by that board's readers, and the operator's own run still by the operator", async () => {
    await setUp("@operator");
    const id = await start("@operator");
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    markSession(h.db, id, "home");
    const read = async (headers: Record<string, string>) => (await call("GET", `/api/sessions/${id}`, undefined, headers)).status;
    expect([await read({}), await read(employee)]).toEqual([200, 404]);
  });

  it("is stopped by an owner and by no agent, as any run is", async () => {
    await setUp("@operator");
    const id = await start("@operator");
    expect((await call("POST", `/api/sessions/${id}/stop`, {}, employee)).status).toBe(404);
    expect((await call("POST", `/api/sessions/${id}/stop`, {})).status).toBe(200);
  });
});

describe("what the rule costs", () => {
  it("reads the runs a fixed number of times, however many sessions a list holds", async () => {
    await setUp(member);
    await start(member);
    const todo = await createTodo({ title: "release", department: "platform" });
    const parent = newSession("route-worker");
    const grow = (count: number) => {
      for (let i = 0; i < count; i += 1) h.db.prepare("UPDATE sessions SET parent_session_id = ?, work_item_id = ? WHERE id = ?").run(parent, todo, newSession("route-worker"));
    };
    const reads = async (url: string) => {
      const prepare = vi.spyOn(h.db, "prepare");
      try {
        await expectStatus(call("GET", url), 200);
        return prepare.mock.calls.filter(([sql]) => sql.includes("calendar_runs")).length;
      } finally {
        prepare.mockRestore();
      }
    };
    const urls = ["/api/sessions", "/api/sessions?limit=0", `/api/sessions/${parent}/children`, `/api/sessions/${parent}/waits`,
      `/api/work-items/${todo}/sessions`, `/api/work-items/${todo}/sessions?tree=1`, "/api/auto-dispatch/sessions", "/api/search/global?q=Calendar"];
    const few = [];
    for (const url of urls) few.push(await reads(url));
    grow(40);
    for (const [index, url] of urls.entries()) expect([url, await reads(url)]).toEqual([url, few[index]]);
  });
});
