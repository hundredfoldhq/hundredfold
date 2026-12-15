import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";
import {
  at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar,
} from "./placement-harness.js";

/**
 * Whose calendar a session may use (spec A4): the operator's for any employee, another user's only for a session that
 * acts for them or an employee they granted on their personal board. The gateway decides it from its own records.
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");
let bob: string;
let eve: string;
let boss: string;

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    `user:${createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id}`;
  bob = user("bob", "member");
  eve = user("eve", "member");
  boss = user("boss", "owner");
  for (const department of ["platform", "design"]) {
    upsertGrant(db, { userId: bob.slice("user:".length), department, role: "collaborator", grantedBy: "@operator" });
  }
}, 60_000);
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
});

interface Who { employee?: string | null; actsFor?: string; onBoard?: string }

/** A tool call from a new session of `employee`, acting for `actsFor` with their full access or on one board only. */
async function session({ employee = "route-worker", actsFor, onBoard }: Who = {}): Promise<Record<string, string>> {
  const { id } = registry.createSession({
    engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, ...(employee ? { employee } : {}),
  } as never);
  const { recordRequester } = await import("../privacy/requesters.js");
  if (actsFor) recordRequester(db, id, { person: actsFor, source: onBoard ? "dispatch" : "started", scopeBoard: onBoard ?? null });
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  };
}

const RANGE = `from=${MONDAY}&to=2027-01-10`;
const read = async (who: Record<string, string>, owner?: string) =>
  call("GET", `/api/calendar?${RANGE}${owner ? `&owner=${owner}` : ""}`, undefined, who);
const answered = async (who: Record<string, string>, owner?: string) => {
  const reply = await read(who, owner);
  return reply.status === 200 ? reply.body.owner : [reply.status, reply.body.code];
};

const FORBIDDEN = [403, "calendar_owner_forbidden"];

describe("the calendar a session may name", () => {
  it("is the operator's for any employee, whoever the session acts for", async () => {
    expect(await answered(await session(), "@operator")).toBe("@operator");
    expect(await answered(await session({ actsFor: bob }), "@operator")).toBe("@operator");
  });

  it("is the operator's for a session of no employee only when it acts for the operator", async () => {
    expect(await answered(await session({ employee: null }), "@operator")).toEqual(FORBIDDEN);
    expect(await answered(await session({ employee: null, actsFor: bob }), "@operator")).toEqual(FORBIDDEN);
    expect(await answered(await session({ employee: null, actsFor: "@operator" }), "@operator")).toBe("@operator");
    expect(await answered(await session({ employee: null, actsFor: boss }), "@operator")).toBe("@operator");
  });

  it("is another user's only for a session that acts for them", async () => {
    expect(await answered(await session(), bob)).toEqual(FORBIDDEN);
    expect(await answered(await session({ actsFor: "@operator" }), bob)).toEqual(FORBIDDEN);
    expect(await answered(await session({ actsFor: eve }), bob)).toEqual(FORBIDDEN);
    expect(await answered(await session({ actsFor: bob }), bob)).toBe(bob);
  });

  it("is not another user's for a session that acts for them on one board only", async () => {
    expect(await answered(await session({ actsFor: bob, onBoard: "platform" }), bob)).toEqual(FORBIDDEN);
  });

  it("is another user's for an employee they granted, until the grant goes", async () => {
    makePrivate(db, "bobs", { personalOwner: bob, changedBy: bob });
    expect(await answered(await session(), bob)).toEqual(FORBIDDEN);
    grantEmployee(db, "bobs", "route-worker");
    const granted = await session();
    expect(await answered(granted, bob)).toBe(bob);
    expect(await answered(granted, eve)).toEqual(FORBIDDEN);
    db.prepare("DELETE FROM board_employee_grants").run();
    expect(await answered(granted, bob)).toEqual(FORBIDDEN);
  });

  it("is not opened by a grant on any other board of theirs", async () => {
    makePrivate(db, "project", { changedBy: bob });
    grantEmployee(db, "project", "route-worker");
    expect(await answered(await session(), bob)).toEqual(FORBIDDEN);
  });

  it("is nobody's for a session acting for a disabled account", async () => {
    const acting = await session({ employee: null, actsFor: eve });
    expect(await answered(acting, eve)).toBe(eve);
    const { updateUser } = await import("../../accounts/users.js");
    updateUser(db, eve.slice("user:".length), { status: "disabled" });
    expect(await answered(acting, eve)).toEqual(FORBIDDEN);
    expect(await answered(acting)).toEqual([400, "calendar_owner_required"]);
    updateUser(db, eve.slice("user:".length), { status: "active" });
  });
});

describe("the calendar a session means when it names none", () => {
  it("is that of the person it acts for", async () => {
    expect(await answered(await session({ actsFor: bob }))).toBe(bob);
    expect(await answered(await session({ actsFor: "@operator" }))).toBe("@operator");
    // Call C27: an instance owner's calendar is the operator's, unless they name their own.
    expect(await answered(await session({ actsFor: boss }))).toBe("@operator");
    expect(await answered(await session({ actsFor: boss }), boss)).toBe(boss);
  });

  it("is refused for one that acts for nobody, or on one board only", async () => {
    for (const who of [{}, { actsFor: bob, onBoard: "platform" }]) {
      expect(await answered(await session(who))).toEqual([400, "calendar_owner_required"]);
    }
  });
});

describe("a write", () => {
  const busy = { title: "Dentist", start: "2027-01-05T09:00", end: "2027-01-05T10:00" };

  it("lands on the calendar of the person the session acts for, and nowhere the server refuses", async () => {
    const made = await expectStatus(call("POST", "/api/calendar/busy", busy, await session({ actsFor: bob })), 201);
    expect(made.busy.owner).toBe(bob);
    for (const who of [await session(), await session({ actsFor: eve })]) {
      const refusals = [
        await call("POST", "/api/calendar/busy", { ...busy, owner: bob }, who),
        await call("PATCH", `/api/calendar/busy/${made.busy.id}`, { title: "Mine" }, who),
        await call("DELETE", `/api/calendar/busy/${made.busy.id}`, {}, who),
        await call("POST", "/api/calendar/time-off", { owner: bob, from: MONDAY, to: MONDAY }, who),
        await call("PUT", `/api/calendar/overrides/${MONDAY}`, { owner: bob, kind: "off" }, who),
        // The routes that may carry no body read one only when its length says it is there.
        await call("POST", "/api/calendar/runs", { owner: bob }, { ...who, "content-length": "99" }),
        await call("POST", "/api/calendar/replan-from-now", { owner: bob }, { ...who, "content-length": "99" }),
        await call("PATCH", "/api/calendar/settings", { owner: bob, enabled: true }, who),
      ];
      expect(refusals.map((reply) => [reply.status, reply.body.code])).toEqual(refusals.map(() => FORBIDDEN));
    }
    expect(db.prepare("SELECT title FROM calendar_busy_blocks WHERE id = ?").pluck().get(made.busy.id)).toBe("Dentist");
  });

  it("of a Google connection stays a person's, whoever the session acts for", async () => {
    const who = await session({ actsFor: "@operator" });
    for (const [method, url] of [["GET", "/api/calendar/google/status"], ["POST", "/api/calendar/google/sync"], ["POST", "/api/calendar/google/disconnect"]] as const) {
      const reply = await call(method, url, method === "GET" ? undefined : {}, who);
      expect([url, reply.status, reply.body.code]).toEqual([url, ...FORBIDDEN]);
    }
  });
});

describe("a Todo's scheduling fields", () => {
  const bobsTodo = async (department = "platform") => {
    const id = await createTodo({ title: "bob's", department });
    const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: bob, expectedVersion: version }), 200);
    return id;
  };
  const write = async (id: string, who: Record<string, string>) => {
    const { version } = await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
    const reply = await call("PATCH", `/api/work-items/${id}/schedule`,
      { expectedVersion: version, fixedStart: "2027-01-05T09:00", fixedDurationMin: 60 }, who);
    return reply.status === 200 ? 200 : [reply.status, reply.body.code];
  };

  it("are changed only by a session that may use the calendar the Todo is on", async () => {
    const id = await bobsTodo();
    expect(await write(id, await session())).toEqual(FORBIDDEN);
    expect(await write(id, await session({ actsFor: eve }))).toEqual(FORBIDDEN);
    expect(db.prepare("SELECT fixed_start FROM todo_schedule WHERE todo_id = ?").pluck().get(id)).toBeUndefined();
    expect(await write(id, await session({ actsFor: bob }))).toBe(200);
  });

  it("are changed by a session dispatched for that person, on that Todo's board and no other", async () => {
    const dispatched = await session({ actsFor: bob, onBoard: "platform" });
    expect(await write(await bobsTodo(), dispatched)).toBe(200);
    expect(await write(await bobsTodo("design"), dispatched)).toEqual(FORBIDDEN);
  });

  it("stay anyone's to change on the operator's calendar, and the operator's on every one", async () => {
    expect(await write(await createTodo({ title: "open" }), await session())).toBe(200);
    expect(await write(await bobsTodo(), {})).toBe(200);
  });
});
