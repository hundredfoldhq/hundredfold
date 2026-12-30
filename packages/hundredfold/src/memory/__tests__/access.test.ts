import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "./api-world.js";

let w: MemoryWorld;
let access: typeof import("../access.js");
let pairBrowser: typeof import("../../accounts/__tests__/operator-world.js").pairBrowser;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  access = await import("../access.js");
  ({ pairBrowser } = await import("../../accounts/__tests__/operator-world.js"));
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const hide = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department);

const EVERY_ROUTE: ReadonlyArray<[string, string, unknown?]> = [
  ["GET", "/api/memory/scope"],
  ["POST", "/api/memory/recall", { query: "anything" }],
  ["POST", "/api/memory/entries", { text: "a fact", store: "company" }],
  ["GET", "/api/memory/entries/mem_000000000000"],
  ["PATCH", "/api/memory/entries/mem_000000000000", { text: "b", version: 1 }],
  ["POST", "/api/memory/entries/mem_000000000000/archive", { version: 1 }],
  ["POST", "/api/memory/entries/mem_000000000000/restore", { version: 1 }],
  ["GET", "/api/memory/status"],
];

describe("a request that names nobody", () => {
  const identify = { code: "identify_session", error: expect.stringContaining("x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY") };
  const refused = async (headers: Record<string, string>, bearer = true) => {
    for (const [method, url, body] of EVERY_ROUTE) {
      const reply = await w.h.request(method, url, { bearer, headers, ...(body === undefined ? {} : { body }) });
      expect({ url, status: reply.status, body: reply.body }).toEqual({ url, status: 403, body: identify });
    }
  };

  it("is refused with the gateway's bearer token alone, which every session's shell holds", async () => {
    const before = w.h.db.prepare("SELECT COUNT(*) FROM memory_activity").pluck().get();
    await refused({});
    // Nobody is known to have asked, so nothing is recorded, and nothing was done.
    expect(w.h.db.prepare("SELECT COUNT(*) FROM memory_activity").pluck().get()).toBe(before);
    expect(w.h.db.prepare("SELECT COUNT(*) FROM memory_entries").pluck().get()).toBe(0);
  });

  it("is refused when the identity it claims does not verify", async () => {
    const session = w.session("support-agent");
    const other = w.session("platform-agent");
    const good = w.headersOf(session.id);
    await refused({ "x-hundredfold-caller-session": session.id });
    await refused({ ...good, "x-hundredfold-session-capability": w.headersOf(other.id)["x-hundredfold-session-capability"]! });
    await refused({ ...good, "x-hundredfold-caller-session": "no-such-session" });
    await refused({ "x-hundredfold-tool-call": "1" });
  });

  it("is refused though a signed-in browser's cookie rides with the claim", async () => {
    await refused({ cookie: w.op.cookie, "x-hundredfold-caller-session": w.session("support-agent").id });
  });

  it("is refused with a device id and no secret, or a secret that does not verify", async () => {
    const [secret, device] = w.op.cookie.split("; ");
    await refused({ cookie: device! });
    await refused({ cookie: `${secret}x; ${device}` });
  });
});

describe("a person", () => {
  const status = (cookie: string) => w.h.request("GET", "/api/memory/status", { cookie });

  it("is a signed-in owner or a paired browser", async () => {
    expect((await status(w.op.cookie)).status).toBe(200);
    expect((await status(await pairBrowser(w.h))).status).toBe(200);
  });

  it("is nobody once the account behind the sign-in is not an active owner", async () => {
    const world = await import("../../accounts/__tests__/operator-world.js");
    expect((await world.confirm(w.h, w.op)).status).toBe(200);
    const second = await world.makeOwner(w.h, "sam@example.test");
    expect((await status(second.cookie)).status).toBe(200);
    w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(second.id);
    expect((await status(second.cookie)).status).toBeGreaterThanOrEqual(401);
    expect(access.memoryCaller(w.h.db, { cookie: second.cookie }, w.h.home)).toBeNull();
  });

  it("is refused as a board member on every memory route, as on every route outside theirs", async () => {
    const member = await w.h.join("cleo@example.test", "collaborator", "ops", "Cleo");
    for (const [method, url, body] of EVERY_ROUTE) {
      const reply = await w.h.as(member, method, url, body);
      expect({ url, status: reply.status }).toEqual({ url, status: 403 });
    }
    // Stream I asks what a member is to a store here.
    expect(access.personStoreRole(w.h.db, member.userId, "board:ops")).toBe("collaborator");
    expect(access.personStoreRole(w.h.db, member.userId, "board:support")).toBeNull();
    expect(access.personStoreRole(w.h.db, member.userId, "company")).toBeNull();
  });
});

describe("a private store", () => {
  const THEIRS = { personalOwner: "user:somebody" };
  const hideFrom = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department, THEIRS);

  it("is read by its board's members alone, by what each is on the board", async () => {
    const member = await w.h.join("robin@example.test", "collaborator", "ops", "Robin");
    await hide("ops");
    expect(access.isPrivateStore(w.h.db, "board:ops")).toBe(true);
    // The operator made it private, so it is theirs to manage as its owner.
    expect(access.personStoreRole(w.h.db, w.op.id, "board:ops")).toBe("owner");
    expect(access.personStoreRole(w.h.db, member.userId, "board:ops")).toBe("collaborator");
    expect(access.isPrivateStore(w.h.db, "company")).toBe(false);
  });

  it("never opens by the company's owner role, and a personal store only to its owner", async () => {
    const member = await w.h.join("robin@example.test", "owner", "ops", "Robin");
    await hideFrom("ops");
    expect([w.op.id, undefined, member.userId].map((userId) => access.personStoreRole(w.h.db, userId, "board:ops"))).toEqual([null, null, null]);
  });

  it("stays closed to a second owner, and to a browser with no account once the operator is confirmed", async () => {
    const world = await import("../../accounts/__tests__/operator-world.js");
    expect((await world.confirm(w.h, w.op)).status).toBe(200);
    const second = await world.makeOwner(w.h, "nico@example.test");
    await hide("ops");
    const roles = (store: "company" | "board:ops") => [second.id, undefined].map((userId) => access.personStoreRole(w.h.db, userId, store));
    for (const confirmed of [false, true]) {
      world.forgetChoice(w.h);
      if (confirmed) expect((await world.confirm(w.h, w.op)).status).toBe(200);
      // Until one account is confirmed, every owner account and a browser with none are the operator.
      expect({ confirmed, roles: roles("board:ops") }).toEqual({ confirmed, roles: confirmed ? [null, null] : ["owner", "owner"] });
      expect(roles("company")).toEqual(["operator", "operator"]);
    }
  });
});

describe("what a role may do to an entry", () => {
  it("lets a viewer only read", () => {
    for (const archived of [false, true]) expect(Object.values(access.entryCan("viewer", archived)).every((may) => !may)).toBe(true);
    expect(Object.values(access.entryCan(null, false)).every((may) => !may)).toBe(true);
  });

  it("lets a collaborator and a board owner edit, move, archive, restore and pin, and not delete", () => {
    for (const role of ["collaborator", "owner"] as const) {
      expect(access.entryCan(role, false)).toEqual({ edit: true, move: true, archive: true, restore: false, pin: true, delete: false });
      expect(access.entryCan(role, true)).toEqual({ edit: true, move: true, archive: false, restore: true, pin: false, delete: false });
    }
  });

  it("lets the operator delete an archived entry", () => {
    expect(access.entryCan("operator", false).delete).toBe(false);
    expect(access.entryCan("operator", true).delete).toBe(true);
  });

  it("lets a private store's owner alone delete an archived entry of it", () => {
    expect(["owner", "collaborator", "viewer", "operator"].map((role) => access.entryCan(role as never, true, true).delete))
      .toEqual([true, false, false, false]);
    expect(access.entryCan("owner", false, true).delete).toBe(false);
  });

  it("is the company's view for an owner and a paired browser", () => {
    expect(access.personStoreRole(w.h.db, w.op.id, "company")).toBe("operator");
    expect(access.personStoreRole(w.h.db, undefined, "board:support")).toBe("operator");

  });
});
