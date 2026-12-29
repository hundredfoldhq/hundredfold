import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import { FakeGoogle, SECRETS, type FakeCall } from "../../calendar/google/__tests__/fake-google.js";
import { FakeCalendar, PRIMARY } from "../../calendar/google/__tests__/fake-calendar.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-google-"));

/** What the operator's own channel was sent: a member's calendar must never be in it. */
const channel = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock("../../sessions/operator-notification.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/operator-notification.js")>()),
  notifyOperatorChannel: (message: string, onResult?: (sent: boolean) => void) => {
    channel.sent.push(message);
    onResult?.(true);
  },
}));

/** T080b: a member connects, chooses, syncs and disconnects their own Google account, through the member gate. */

const WORK = "work@group.example.com";
const CLIENT = { clientId: "client-id-12345", clientSecret: SECRETS.clientSecret };
const redirect = (state: string) => `http://127.0.0.1/api/calendar/google/callback?state=${state}&code=${SECRETS.code}`;

let h: BoardHarness;
let mia: Member;
let vic: Member;
let fake: FakeGoogle;
let cal: FakeCalendar;
/** While set, Google answers every Calendar call with an outage. */
let outage = false;
/** While set, Google says the grant it is asked to renew is over. */
let grantOver = false;
/** What happens while Google is answering a call: the call is made, and its answer comes after this. */
let meanwhile: ((call: FakeCall) => Promise<void>) | undefined;
let sync: import("../../calendar/google/sync.js").GoogleSync;
let auth: import("../../calendar/google/oauth.js").GoogleAuth;

/** A range of the calendar that holds the events the tests add, which are hours from now. */
const thisMonth = () => `from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)}`;
const ownerOf = (member: Member) => `user:${member.userId}`;
const status = (member: Member, query = "") => h.as(member, "GET", `/api/calendar/google/status${query}`);
const settle = (member: Member) => sync.exclusive(ownerOf(member), async () => undefined);

const soon = (hours: number, minutes = 60) => {
  const start = new Date(Math.ceil((Date.now() + hours * 3_600_000) / 900_000) * 900_000);
  return { start: { dateTime: start.toISOString() }, end: { dateTime: new Date(start.getTime() + minutes * 60_000).toISOString() } };
};
const event = (summary: string, hours: number) => ({ summary, ...soon(hours), organizer: { self: true } });

async function connect(member: Member): Promise<void> {
  const started = await h.as(member, "POST", "/api/calendar/google/start", {});
  expect(started.status, started.text).toBe(200);
  const finished = await h.as(member, "POST", "/api/calendar/google/finish", { state: started.body.state, redirectedUrl: redirect(started.body.state) });
  expect(finished.status, finished.text).toBe(200);
  await settle(member);
}

/** Every connection made by an earlier test is forgotten, as an account's deletion would, before the next begins. */
async function disconnectEveryone(): Promise<void> {
  const { forgetOwner } = await import("../../calendar/google/disconnect.js");
  for (const owner of [ownerOf(mia), ownerOf(vic), "@operator"]) {
    await sync.exclusive(owner, async () => undefined);
    await forgetOwner({ db: h.db, home: h.home, auth, owner });
  }
}

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London", google: CLIENT } });
  const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
  ensureDepartmentRegistered("sales");
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
  const { upsertGrant } = await import("../board-members.js");
  upsertGrant(h.db, { userId: mia.userId, department: "design", role: "viewer", grantedBy: "test" });
  const { GoogleAuth } = await import("../../calendar/google/oauth.js");
  const { calendarServices } = await import("../../gateway/api.js");
  fake = new FakeGoogle();
  fake.handler = async (call) => {
    if (grantOver && call.form?.get("grant_type") === "refresh_token") return { status: 400, body: { error: "invalid_grant" } };
    const reply = outage && call.url.hostname === "www.googleapis.com" ? { status: 503, body: {} } : await cal.handler(call);
    await meanwhile?.(call);
    return reply;
  };
  auth = new GoogleAuth({ db: () => h.db, home: h.home, config: () => h.context.getConfig(), transport: fake.transport, sleep: async () => {} });
  h.context.googleAuth = auth;
  sync = calendarServices(h.context).googleSync();
  for (const member of [mia, vic]) {
    expect((await h.as(member, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  }
}, 60_000);

afterAll(async () => { await h.close(); });

beforeEach(async () => {
  outage = false;
  grantOver = false;
  meanwhile = undefined;
  channel.sent.length = 0;
  h.context.config.calendar.google = { ...CLIENT };
  await disconnectEveryone();
  cal = new FakeCalendar();
  cal.addCalendar(WORK, "Work");
  fake.calls.length = 0;
});

describe("a member connecting their own Google account", () => {
  it("connects, chooses calendars and syncs their own calendar, and the operator's is not theirs", async () => {
    expect((await status(mia)).body).toMatchObject({ connected: false, clientConfigured: true });
    await connect(mia);
    expect((await status(mia)).body).toMatchObject({ connected: true, account: PRIMARY, status: "ok" });
    expect(h.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual([ownerOf(mia)]);
    const { tokenFilePath } = await import("../../calendar/google/token-files.js");
    expect(fs.existsSync(tokenFilePath(h.home, ownerOf(mia)))).toBe(true);
    // The operator's calendar and another member's are as they were: not connected.
    expect((await h.operator("GET", "/api/calendar/google/status")).body.connected).toBe(false);
    expect((await status(vic)).body.connected).toBe(false);

    cal.userAdds(WORK, "standup", event("Standup", 3));
    const chosen = await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
    expect(chosen.status, chosen.text).toBe(200);
    expect(chosen.body.readCalendars).toEqual([{ id: WORK, name: "Work" }]);
    await settle(mia);
    const synced = await h.as(mia, "POST", "/api/calendar/google/sync", {});
    expect(synced.status).toBe(202);
    await settle(mia);
    const after = (await status(mia)).body;
    expect(after.lastSyncAt).not.toBeNull();
    expect(h.db.prepare("SELECT owner, title FROM calendar_external_events").all()).toEqual([{ owner: ownerOf(mia), title: "Standup" }]);
    const view = await h.as(mia, "GET", `/api/calendar?${thisMonth()}`);
    expect(view.text).toContain("Standup");
    // What it wrote is on a calendar of its own, marked and private.
    expect(fake.calls.some((call) => call.method === "POST" && call.url.pathname === "/calendar/v3/calendars")).toBe(true);
  });

  it("disconnects, deleting the calendar it made when asked, and forgets the account", async () => {
    await connect(mia);
    await h.as(mia, "POST", "/api/calendar/google/sync", {});
    await settle(mia);
    const disconnected = await h.as(mia, "POST", "/api/calendar/google/disconnect", { deleteCalendar: true });
    expect([disconnected.status, disconnected.body]).toEqual([200, { connected: false }]);
    expect([...cal.calendars.keys()].filter((id) => id.startsWith("made-"))).toEqual([]);
    expect((await status(mia)).body.connected).toBe(false);
    const { tokenFilePath } = await import("../../calendar/google/token-files.js");
    expect(fs.existsSync(tokenFilePath(h.home, ownerOf(mia)))).toBe(false);
    expect(fake.calls.some((call) => call.url.pathname === "/revoke")).toBe(true);
  });

  it("answers an instance with no Google client by saying the operator has to set it up", async () => {
    delete h.context.config.calendar.google;
    const reply = await status(mia);
    expect(reply.body).toMatchObject({ connected: false, clientConfigured: false });
    const started = await h.as(mia, "POST", "/api/calendar/google/start", {});
    expect([started.status, started.body.code]).toEqual([409, "google_client_not_configured"]);
  });

  it("is closed while the calendar is off", async () => {
    h.context.config.calendar.enabled = false;
    try {
      expect((await status(mia)).status).toBe(404);
      expect((await h.as(mia, "POST", "/api/calendar/google/start", {})).status).toBe(404);
    } finally {
      h.context.config.calendar.enabled = true;
    }
  });
});

describe("the instance's OAuth client", () => {
  it("is never shown to a member, nor settable by one", async () => {
    await connect(mia);
    for (const reply of [await status(mia), await h.as(mia, "GET", "/api/calendar/settings"), await h.as(mia, "POST", "/api/calendar/google/start", {})]) {
      expect(reply.text).not.toContain(CLIENT.clientSecret);
      // The consent address names the client to Google, the one place its id goes; the member's page is told only that it is set up.
      if (!reply.text.includes("authUrl")) expect(reply.text).not.toContain(CLIENT.clientId);
    }
    expect((await status(mia)).body.clientConfigured).toBe(true);
    // Not through the calendar's own settings, not through the config, and not through the Google routes.
    expect((await h.as(mia, "PATCH", "/api/calendar/settings", { google: { clientId: "mine", clientSecret: "mine" } })).status).toBe(400);
    expect((await h.as(mia, "PATCH", "/api/calendar/google", { google: { clientId: "mine" } })).status).toBe(400);
    expect((await h.as(mia, "GET", "/api/config")).status).toBe(403);
    expect((await h.as(mia, "PUT", "/api/config", { calendar: { google: { clientId: "mine" } } })).status).toBe(403);
    expect(h.context.config.calendar.google).toEqual(CLIENT);
  });
});

describe("a member's calendar is their own", () => {
  const other = (member: Member) => ownerOf(member);

  it("refuses a request that names anyone else's calendar, and never answers it for their own", async () => {
    await connect(mia);
    const requests: Array<[string, string, Record<string, unknown>?]> = [
      ["GET", `/api/calendar/google/status?owner=${other(mia)}`],
      ["GET", "/api/calendar/google/status?owner=@operator"],
      ["POST", "/api/calendar/google/start", { owner: other(mia) }],
      ["POST", "/api/calendar/google/start", { owner: "@operator" }],
      ["PATCH", "/api/calendar/google", { owner: other(mia), hideTitles: true }],
      ["POST", "/api/calendar/google/sync", { owner: other(mia) }],
      ["POST", "/api/calendar/google/disconnect", { owner: other(mia), deleteCalendar: true }],
      ["POST", "/api/calendar/google/disconnect", { owner: "@operator", deleteCalendar: false }],
      ["PATCH", `/api/calendar/events/${WORK}/e1`, { owner: other(mia), ignored: true }],
      ["POST", `/api/calendar/events/${WORK}/e1/todo`, { owner: other(mia) }],
      ["DELETE", `/api/calendar/events/${WORK}/e1/todo`, { owner: other(mia) }],
    ];
    for (const [method, url, body] of requests) {
      const reply = await h.as(vic, method, url, method === "GET" ? undefined : body ?? {});
      expect([method, url, reply.status, reply.body?.code]).toEqual([method, url, 403, "calendar_owner_forbidden"]);
    }
    // Vic's own connection was never made, Mia's is as it was, and nothing was written for either to Google.
    expect(h.db.prepare("SELECT owner, status, hide_titles FROM calendar_connections").all())
      .toEqual([{ owner: other(mia), status: "ok", hide_titles: 0 }]);
    expect(fake.calls.filter((call) => call.method === "DELETE")).toEqual([]);
  });

  it("does not let a member read, change or disconnect another's connection by not naming it", async () => {
    await connect(mia);
    cal.userAdds(WORK, "private-one", event("Mia only", 3));
    await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
    await settle(mia);
    // Vic naming nobody has his own calendar: not connected, nothing of Mia's in it.
    const own = await status(vic);
    expect(own.body).toMatchObject({ connected: false, readCalendars: [] });
    expect(own.text).not.toContain(PRIMARY);
    expect((await h.as(vic, "PATCH", "/api/calendar/google", { hideTitles: true })).status).toBe(409);
    expect((await h.as(vic, "POST", "/api/calendar/google/sync", {})).status).toBe(409);
    expect((await h.as(vic, "POST", "/api/calendar/google/disconnect", { deleteCalendar: false })).body).toEqual({ connected: false });
    // Nor reach her event: it is in no calendar of his.
    const todo = await h.as(vic, "POST", `/api/calendar/events/${WORK}/private-one/todo`, {});
    expect(todo.status).toBe(404);
    expect((await h.as(vic, "GET", `/api/calendar?${thisMonth()}`)).text).not.toContain("Mia only");
    expect((await status(mia)).body).toMatchObject({ connected: true, account: PRIMARY });
    expect(h.db.prepare("SELECT count(*) FROM calendar_external_events WHERE owner = ?").pluck().get(other(mia))).toBe(1);
  });

  it("answers a calendar that is no one's as a bad request", async () => {
    const reply = await h.as(mia, "POST", "/api/calendar/google/start", { owner: "somebody" });
    expect([reply.status, reply.body.code]).toEqual([400, "calendar_invalid_owner"]);
  });
});

describe("the connection is finished by whoever started it", () => {
  it("refuses another member's, the operator's, and a session's finish of a state they did not start, leaving it good for its owner", async () => {
    const started = await h.as(mia, "POST", "/api/calendar/google/start", {});
    const { state } = started.body;
    const body = { state, redirectedUrl: redirect(state) };
    for (const reply of [await h.as(vic, "POST", "/api/calendar/google/finish", body), await h.operator("POST", "/api/calendar/google/finish", body)]) {
      expect([reply.status, reply.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    }
    expect(fake.tokenCalls()).toEqual([]);
    expect(h.db.prepare("SELECT count(*) FROM calendar_connections").pluck().get()).toBe(0);
    // It was not spent: its owner finishes it.
    const finished = await h.as(mia, "POST", "/api/calendar/google/finish", body);
    expect([finished.status, finished.body]).toEqual([200, { connected: true, account: PRIMARY }]);
    await settle(mia);
    expect(h.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual([ownerOf(mia)]);
  });

  it("refuses the same state when it reaches the exchange for another owner, as the exchange alone decides it", async () => {
    const { state } = auth.start(ownerOf(mia));
    await expect(auth.finish(state, redirect(state), ownerOf(vic))).rejects.toMatchObject({ kind: "state_mismatch" });
    expect(fake.tokenCalls()).toEqual([]);
    await expect(auth.finish(state, redirect(state), ownerOf(mia))).resolves.toMatchObject({ owner: ownerOf(mia) });
  });

  it("does not let a member's start take over another's attempt", async () => {
    const first = (await h.as(mia, "POST", "/api/calendar/google/start", {})).body;
    await h.as(vic, "POST", "/api/calendar/google/start", {});
    const finished = await h.as(mia, "POST", "/api/calendar/google/finish", { state: first.state, redirectedUrl: redirect(first.state) });
    expect(finished.status, finished.text).toBe(200);
    await settle(mia);
  });
});

describe("Todos made from a member's events", () => {
  const todoOn = (todoId: string) => h.db.prepare("SELECT department FROM work_items WHERE id = ?").pluck().get(todoId) as string;
  const personalOf = (member: Member) =>
    h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(ownerOf(member)) as string | undefined;

  async function eventsRead(...ids: Array<[string, string, number]>): Promise<void> {
    await connect(mia);
    for (const [id, title, hours] of ids) cal.userAdds(WORK, id, event(title, hours));
    expect((await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] })).status).toBe(200);
    await settle(mia);
    await h.as(mia, "POST", "/api/calendar/google/sync", {});
    await settle(mia);
  }

  it("go only to a board the member can write to, as a rule and as a request", async () => {
    await eventsRead(["a", "Roof", 3], ["b", "Gutters", 5], ["c", "Paint", 7]);
    const rule = (board: string | null) => h.as(mia, "PATCH", "/api/calendar/google", { todoRules: { board } });
    expect((await rule("ops")).status).toBe(200);
    expect((await rule(null)).status).toBe(200);
    // A project ref is no board here: these routes take none in this version (specs/018-todo-projects).
    for (const board of ["design", "sales", "no-such-board", "ops:website"]) {
      const reply = await rule(board);
      expect([board, reply.status, reply.body.error]).toEqual([board, 400, "todoRules.board is not a board you can use"]);
    }
    for (const board of ["design", "sales", "no-such-board", "ops:website"]) {
      expect((await h.as(mia, "POST", `/api/calendar/events/${WORK}/a/todo`, { board })).status, board).toBe(400);
    }
    const onOps = await h.as(mia, "POST", `/api/calendar/events/${WORK}/a/todo`, { board: "ops" });
    expect(onOps.status, onOps.text).toBe(201);
    expect(todoOn(onOps.body.todoId)).toBe("ops");
    // With no board named it is theirs alone: their personal board.
    const mine = await h.as(mia, "POST", `/api/calendar/events/${WORK}/b/todo`, {});
    expect(mine.status, mine.text).toBe(201);
    expect(todoOn(mine.body.todoId)).toBe(personalOf(mia));
    expect(personalOf(mia)).toBeDefined();
  });

  it("are checked again when a rule makes one, so a role taken away since is not used", async () => {
    const { upsertGrant } = await import("../board-members.js");
    await eventsRead(["a", "Roof #todo", 3]);
    expect((await h.as(mia, "PATCH", "/api/calendar/google", { todoRules: { titleTag: "#todo", board: "ops" } })).status).toBe(200);
    await h.as(mia, "POST", "/api/calendar/google/sync", {});
    await settle(mia);
    const first = h.db.prepare("SELECT todo_id FROM calendar_google_events WHERE kind = 'link' AND event_id = 'a'").pluck().get() as string;
    expect(todoOn(first)).toBe("ops");

    upsertGrant(h.db, { userId: mia.userId, department: "ops", role: "viewer", grantedBy: "test" });
    try {
      cal.userAdds(WORK, "b", event("Gutters #todo", 5));
      await h.as(mia, "POST", "/api/calendar/google/sync", {});
      await settle(mia);
      const second = h.db.prepare("SELECT todo_id FROM calendar_google_events WHERE kind = 'link' AND event_id = 'b'").pluck().get() as string;
      expect(todoOn(second)).toBe(personalOf(mia));
      expect(todoOn(second)).not.toBe("ops");
      // The same for a request that was checked a moment earlier and has since lost its role.
      const { writableBoard } = await import("../../calendar/google/boards.js");
      expect(writableBoard(h.db, ownerOf(mia), "ops")).toBeNull();
    } finally {
      upsertGrant(h.db, { userId: mia.userId, department: "ops", role: "collaborator", grantedBy: "test" });
    }
    const { writableBoard } = await import("../../calendar/google/boards.js");
    expect(writableBoard(h.db, ownerOf(mia), "ops")).toBe("ops");
  });
});

describe("a board made private without the member", () => {
  it("takes nothing more of theirs, whatever role they still hold on it, from a rule or a request", async () => {
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    const boardOf = (eventId: string) => h.db.prepare(
      "SELECT w.department FROM calendar_google_events g JOIN work_items w ON w.id = g.todo_id WHERE g.kind = 'link' AND g.event_id = ?",
    ).pluck().get(eventId);
    await connect(mia);
    cal.userAdds(WORK, "before", event("Roof #todo", 3));
    const chosen = await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }], todoRules: { titleTag: "#todo", board: "ops" } });
    expect(chosen.status, chosen.text).toBe(200);
    await settle(mia);
    await sync.sync(ownerOf(mia));
    expect(boardOf("before")).toBe("ops");

    makePrivate(h.db, "ops", { personalOwner: ownerOf(vic), changedBy: ownerOf(vic) });
    try {
      // Her role on it would still let her write, so only not being able to read it keeps her Todos off it.
      const { ownerMayWriteTo } = await import("../../calendar/google/boards.js");
      expect(ownerMayWriteTo(h.db, ownerOf(mia), "ops")).toBe(true);
      cal.userAdds(WORK, "after", event("Gutters #todo", 5));
      cal.userAdds(WORK, "asked", event("Paint", 7));
      await sync.sync(ownerOf(mia));
      const personal = h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(ownerOf(mia));
      expect(personal).toEqual(expect.any(String));
      expect(boardOf("after")).toBe(personal);
      expect((await h.as(mia, "POST", `/api/calendar/events/${WORK}/asked/todo`, { board: "ops" })).status).toBe(400);
      expect((await h.as(mia, "PATCH", "/api/calendar/google", { todoRules: { board: "ops" } })).status).toBe(400);
    } finally {
      h.db.prepare("DELETE FROM board_privacy WHERE department = 'ops'").run();
    }
  });
});

describe("a personal board is one board", () => {
  it("is the instance owner's own for their `user:` calendar, and a member's own to them", async () => {
    const { createUser } = await import("../users.js");
    const { ownerPersonalBoard } = await import("../../gateway/private-boards.js");
    const host = { getConfig: () => h.context.getConfig() };
    const owner = createUser(h.db, { email: "boss@example.test", displayName: "Boss", passwordHash: null, instanceRole: "owner", createdBy: "test" });
    const shown = ownerPersonalBoard(host, "@operator");
    const personalBoards = () => h.db.prepare("SELECT department, personal_owner FROM board_privacy WHERE personal_owner IS NOT NULL").all();
    const before = personalBoards().length;
    // Todos with no board land on the board the app already shows the operator: no second one.
    expect(ownerPersonalBoard(host, `user:${owner.id}`)).toBe(shown);
    expect(personalBoards()).toHaveLength(before);

    const hers = ownerPersonalBoard(host, ownerOf(mia));
    expect(hers).not.toBe(shown);
    expect(h.db.prepare("SELECT personal_owner FROM board_privacy WHERE department = ?").pluck().get(hers)).toBe(ownerOf(mia));
    expect(ownerPersonalBoard(host, ownerOf(mia))).toBe(hers);
  });

  it("is made for an instance owner's `user:` calendar when the operator has none yet, as theirs", async () => {
    const { createUser } = await import("../users.js");
    const { ownerPersonalBoard } = await import("../../gateway/private-boards.js");
    h.db.prepare("DELETE FROM board_privacy WHERE personal_owner = '@operator'").run();
    const owner = createUser(h.db, { email: "boss2@example.test", displayName: "Boss Two", passwordHash: null, instanceRole: "owner", createdBy: "test" });
    const board = ownerPersonalBoard({ getConfig: () => h.context.getConfig() }, `user:${owner.id}`);
    expect(h.db.prepare("SELECT personal_owner FROM board_privacy WHERE department = ?").pluck().get(board)).toBe("@operator");
    expect(ownerPersonalBoard({ getConfig: () => h.context.getConfig() }, "@operator")).toBe(board);
  });
});

describe("a member's sync failing", () => {
  it("shows in their own calendar status, and none of it reaches the operator's channel", async () => {
    await connect(mia);
    cal.userAdds(WORK, "secret", event("Divorce lawyer", 3));
    await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
    await settle(mia);
    outage = true;
    for (let attempt = 0; attempt < 4; attempt++) await sync.sync(ownerOf(mia));
    const failing = (await status(mia)).body;
    expect(failing).toMatchObject({ connected: true, status: "error" });
    expect(failing.lastError).toEqual(expect.any(String));
    expect(channel.sent).toEqual([]);
  });

  it("keeps a member's expired access to their own status, where the operator's is told in the channel", async () => {
    const { readTokens, writeTokens } = await import("../../calendar/google/token-files.js");
    const lapse = async (owner: string) => {
      writeTokens(h.home, owner, { ...readTokens(h.home, owner)!, expiresAt: new Date(0).toISOString() });
      await sync.sync(owner);
    };
    await connect(mia);
    grantOver = true;
    await lapse(ownerOf(mia));
    expect((await status(mia)).body).toMatchObject({ status: "auth_expired", lastError: expect.stringContaining("expired") });
    expect(channel.sent).toEqual([]);

    // The same for the operator does reach it, so an empty channel above is not for want of a notice.
    grantOver = false;
    await h.operator("PATCH", "/api/calendar/settings", { enabled: true });
    const { state } = auth.start("@operator");
    await auth.finish(state, redirect(state), "@operator");
    grantOver = true;
    await lapse("@operator");
    expect(channel.sent).toEqual([expect.stringContaining("Google access has expired")]);
  });

  it("is told in the operator's channel for the operator's own calendar, which the member's is not", async () => {
    await h.operator("PATCH", "/api/calendar/settings", { enabled: true });
    const started = await h.operator("POST", "/api/calendar/google/start", {});
    await h.operator("POST", "/api/calendar/google/finish", { state: started.body.state, redirectedUrl: redirect(started.body.state) });
    await sync.exclusive("@operator", async () => undefined);
    await connect(mia);
    outage = true;
    for (let attempt = 0; attempt < 6; attempt++) {
      await sync.sync(ownerOf(mia));
      await sync.sync("@operator");
    }
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]).toContain("Google sync is failing");
    expect(channel.sent.join("\n")).not.toContain(PRIMARY);
    await h.operator("POST", "/api/calendar/google/disconnect", { deleteCalendar: false });
  });

  it("says nothing of a Todo whose event was deleted, outside the member's own page", async () => {
    await connect(mia);
    cal.userAdds(WORK, "x", event("Biopsy results", 3));
    await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
    await settle(mia);
    const made = await h.as(mia, "POST", `/api/calendar/events/${WORK}/x/todo`, {});
    expect(made.status, made.text).toBe(201);
    cal.userDeletes(WORK, "x");
    await h.as(mia, "POST", "/api/calendar/google/sync", {});
    await settle(mia);
    expect(h.db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").pluck().all(made.body.todoId).join("\n"))
      .toContain("deleted or declined");
    expect(channel.sent).toEqual([]);
  });
});

describe("a member's account being disabled", () => {
  const googleCalls = () => fake.calls.filter((call) => call.url.hostname === "www.googleapis.com");

  it("is not synced, written for or run for while it is disabled, keeps what it held, and goes on when enabled again", async () => {
    const { updateUser } = await import("../users.js");
    const { calendarRunsOf } = await import("../../gateway/calendar-runs.js");
    const { GoogleSync } = await import("../../calendar/google/sync.js");
    const { calendarServices } = await import("../../gateway/api.js");
    const { tokenFilePath } = await import("../../calendar/google/token-files.js");
    await connect(mia);
    cal.userAdds(WORK, "e1", event("Before", 3));
    await h.as(mia, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
    await settle(mia);
    await sync.sync(ownerOf(mia));
    const titles = () => h.db.prepare("SELECT title FROM calendar_external_events WHERE owner = ? ORDER BY title").pluck().all(ownerOf(mia));
    expect(titles()).toEqual(["Before"]);
    const syncToken = Object.values(JSON.parse(h.db.prepare("SELECT sync_tokens FROM calendar_connections WHERE owner = ?").pluck().get(ownerOf(mia)) as string));

    updateUser(h.db, mia.userId, { status: "disabled" });
    try {
      cal.userAdds(WORK, "e2", event("While disabled", 5));
      const before = fake.calls.length;
      // Every place work starts: a sync asked for, the loop's own sweep, one made after a restart, and a scheduler run.
      await sync.sync(ownerOf(mia));
      (sync as unknown as { tick(): void }).tick();
      const restarted = new GoogleSync({
        db: () => h.db, config: () => h.context.getConfig(), auth: () => auth, repair: () => calendarServices(h.context).repair(),
        personalBoard: () => "ops",
      });
      (restarted as unknown as { tick(): void }).tick();
      await restarted.sync(ownerOf(mia));
      const runs = calendarRunsOf(h.context, () => undefined);
      expect(await runs.fire(ownerOf(mia), "manual")).toBeUndefined();
      expect(await runs.tick("manual")).not.toContain(ownerOf(mia));
      expect(fake.calls.length).toBe(before);
      expect(h.db.prepare("SELECT count(*) FROM calendar_runs WHERE owner = ?").pluck().get(ownerOf(mia))).toBe(0);
      // Kept, not dropped.
      expect(titles()).toEqual(["Before"]);
      expect(fs.existsSync(tokenFilePath(h.home, ownerOf(mia)))).toBe(true);
      expect(h.db.prepare("SELECT count(*) FROM calendar_connections WHERE owner = ?").pluck().get(ownerOf(mia))).toBe(1);
    } finally {
      updateUser(h.db, mia.userId, { status: "active" });
    }

    // Enabled again: the next sync reads what changed meanwhile, from the sync token it held.
    await sync.sync(ownerOf(mia));
    expect(titles()).toEqual(["Before", "While disabled"]);
    const listing = googleCalls().filter((call) => call.url.pathname.endsWith(`/${encodeURIComponent(WORK)}/events`)).at(-1)!;
    expect(syncToken.length).toBeGreaterThan(0);
    expect(listing.url.searchParams.get("syncToken")).toBe(syncToken[0]);
  });
});

describe("a member's account going while Google is answering", () => {
  let joined = 0;
  /** A member of their own for each case, since the case ends their account. */
  const newMember = async () => {
    joined += 1;
    const member = await h.join(`gone${joined}@example.test`, "collaborator", "ops", `Gone ${joined}`);
    expect((await h.as(member, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    return member;
  };
  const remove = async (member: Member) => { expect((await h.operator("DELETE", `/api/people/${member.userId}`)).status).toBe(200); };
  const disable = async (member: Member) => { expect((await h.operator("PATCH", `/api/people/${member.userId}`, { status: "disabled" })).status).toBe(200); };
  /** End the account in the middle of the first call that matches, and keep what was asked of Google after it. */
  const during = (matches: (call: FakeCall) => boolean, act: () => Promise<void>) => {
    const seen = { at: -1, after: () => fake.calls.slice(seen.at + 1) };
    meanwhile = async (call) => {
      if (seen.at >= 0 || !matches(call)) return;
      seen.at = fake.calls.indexOf(call);
      await act();
    };
    return seen;
  };
  const isExchange = (call: FakeCall) => call.form?.get("grant_type") === "authorization_code";
  const isRefresh = (call: FakeCall) => call.form?.get("grant_type") === "refresh_token";
  const isCalendarList = (call: FakeCall) => call.url.pathname === "/calendar/v3/users/me/calendarList";
  const isListing = (id: string) => (call: FakeCall) => call.method === "GET" && call.url.pathname.endsWith(`/${encodeURIComponent(id)}/events`);
  const isRevoke = (call: FakeCall) => call.url.pathname === "/revoke";
  const held = (member: Member) => Object.fromEntries(["calendar_connections", "calendar_external_events", "calendar_google_events"]
    .map((table) => [table, h.db.prepare(`SELECT count(*) FROM ${table} WHERE owner = ?`).pluck().get(ownerOf(member))]));
  const NOTHING = { calendar_connections: 0, calendar_external_events: 0, calendar_google_events: 0 };
  const hasTokens = async (member: Member) =>
    fs.existsSync((await import("../../calendar/google/token-files.js")).tokenFilePath(h.home, ownerOf(member)));

  it.each([
    ["deleted", "the exchange", remove, isExchange],
    ["deleted", "the account's name being asked for", remove, isCalendarList],
    ["disabled", "the exchange", disable, isExchange],
  ] as const)("saves no connection for an account %s during %s, and withdraws the grant", async (_how, _when, end, matches) => {
    const member = await newMember();
    const { state } = (await h.as(member, "POST", "/api/calendar/google/start", {})).body;
    const seen = during(matches, () => end(member));
    const finished = await h.as(member, "POST", "/api/calendar/google/finish", { state, redirectedUrl: redirect(state) });
    await settle(member);
    expect(seen.at).toBeGreaterThanOrEqual(0);
    expect([finished.status, finished.body.code]).toEqual([400, "oauth_exchange_failed"]);
    expect(held(member)).toEqual(NOTHING);
    expect(await hasTokens(member)).toBe(false);
    // The one the exchange had just given.
    expect(fake.calls.filter(isRevoke).map((call) => call.form?.get("token"))).toEqual(["SECRET-refresh"]);
  });

  it("keeps what a disabled account held when it was connecting the same Google account again", async () => {
    const member = await newMember();
    await connect(member);
    const { state } = (await h.as(member, "POST", "/api/calendar/google/start", {})).body;
    during(isExchange, () => disable(member));
    const finished = await h.as(member, "POST", "/api/calendar/google/finish", { state, redirectedUrl: redirect(state) });
    expect(finished.status).toBe(400);
    // One grant covers both: withdrawing the new one would end the connection that is kept.
    expect(fake.calls.filter(isRevoke)).toEqual([]);
    expect(held(member).calendar_connections).toBe(1);
    expect(await hasTokens(member)).toBe(true);
    await remove(member);
  });

  it.each([
    ["deleted", "its calendar is being made", remove, (call: FakeCall) => call.method === "POST" && call.url.pathname === "/calendar/v3/calendars"],
    ["deleted", "the calendars are listed", remove, isCalendarList],
    ["deleted", "a calendar's events are read", remove, isListing(WORK)],
    ["deleted", "its access is renewed", remove, isRefresh],
    ["disabled", "a calendar's events are read", disable, isListing(WORK)],
  ] as const)("writes nothing back from a sync whose account is %s while %s", async (how, _when, end, matches) => {
    const member = await newMember();
    const owner = ownerOf(member);
    const { state } = auth.start(owner);
    await auth.finish(state, redirect(state), owner);
    const { saveConnectionSettings } = await import("../../calendar/google/connections.js");
    const { readTokens, writeTokens } = await import("../../calendar/google/token-files.js");
    saveConnectionSettings(h.db, owner, { readCalendars: [{ id: WORK, name: "Work" }], todoRules: { calendars: [WORK], titleTag: null, board: null } });
    if (matches === isRefresh) writeTokens(h.home, owner, { ...readTokens(h.home, owner)!, expiresAt: new Date(0).toISOString() });
    cal.userAdds(WORK, "late", event("Read too late", 3));
    const before = held(member);
    const todos = () => h.db.prepare("SELECT count(*) FROM work_items WHERE title = 'Read too late'").pluck().get();
    const seen = during(matches, () => end(member));
    await sync.sync(owner);

    expect(seen.at).toBeGreaterThanOrEqual(0);
    expect(held(member)).toEqual(how === "deleted" ? NOTHING : before);
    expect(await hasTokens(member)).toBe(how === "disabled");
    expect(todos()).toBe(0);
    // Nothing more is asked of the calendar once the answer is in.
    expect(seen.after().filter((call) => call.url.hostname === "www.googleapis.com")).toEqual([]);
    // Nor by a later sweep.
    const asked = fake.calls.length;
    await sync.sync(owner);
    (sync as unknown as { tick(): void }).tick();
    expect(fake.calls.slice(asked).filter((call) => !isRevoke(call))).toEqual([]);
    if (how === "disabled") await remove(member);
  });
});

describe("a member's account being deleted", () => {
  it("turns their calendar off, closes the run in progress as interrupted and stops its session, and leaves everyone else's", async () => {
    const { CalendarRuns } = await import("../../calendar/runs/service.js");
    const { insertRun, readRun, setRunRequested, updateRun } = await import("../../calendar/runs/store.js");
    const { calendarServices } = await import("../../gateway/api.js");
    const gone = await h.join("run-gone@example.test", "collaborator", "ops", "Run Gone");
    expect((await h.as(gone, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    const spawned: string[] = [];
    const stopped: string[] = [];
    const kept = h.context.calendarRuns;
    const runs = new CalendarRuns({
      config: () => h.context.getConfig(), repair: () => calendarServices(h.context).repair(), announce: () => undefined,
      spawn: async (input) => { spawned.push(String(input.requester?.person)); return { ok: false, error: "no engine here" }; },
      stopSession: (sessionId) => void stopped.push(sessionId),
    });
    h.context.calendarRuns = runs;
    try {
      const open = (member: Member, sessionId: string) => {
        const id = insertRun(h.db, { owner: ownerOf(member), trigger: "hourly", status: "running", fingerprint: "f", startedAt: new Date().toISOString() });
        updateRun(h.db, id, { sessionId });
        return id;
      };
      const [hers, his] = [open(gone, "session-gone"), open(vic, "session-vic")];
      setRunRequested(h.db, ownerOf(gone), new Date().toISOString());

      expect((await h.operator("DELETE", `/api/people/${gone.userId}`)).status).toBe(200);
      expect(readRun(h.db, hers)).toMatchObject({ status: "interrupted", endedAt: expect.any(String) });
      expect(stopped).toEqual(["session-gone"]);
      expect(h.db.prepare("SELECT enabled, run_requested_at FROM calendar_owners WHERE owner = ?").get(ownerOf(gone))).toEqual({ enabled: 0, run_requested_at: null });
      expect(readRun(h.db, his)?.status).toBe("running");
      expect(h.db.prepare("SELECT enabled FROM calendar_owners WHERE owner = ?").pluck().get(ownerOf(vic))).toBe(1);

      // Were the row on again, nothing would start for someone who is not there.
      h.db.prepare("UPDATE calendar_owners SET enabled = 1 WHERE owner = ?").run(ownerOf(gone));
      const rows = () => h.db.prepare("SELECT count(*) FROM calendar_runs WHERE owner = ?").pluck().get(ownerOf(gone));
      const before = rows();
      expect(await runs.fire(ownerOf(gone), "hourly")).toBeUndefined();
      expect(await runs.tick("manual")).toEqual(expect.any(String));
      expect(rows()).toBe(before);
      expect(spawned).not.toContain(ownerOf(gone));
    } finally {
      runs.stop();
      h.db.prepare("DELETE FROM calendar_runs").run();
      h.db.prepare("UPDATE calendar_owners SET enabled = 0 WHERE owner = ?").run(ownerOf(gone));
      h.context.calendarRuns = kept;
    }
  });

  it("deletes their tokens and synced events, stops their sync, and leaves everyone else's", async () => {
    await connect(mia);
    // His own Google account, as any two people have: a grant is withdrawn only when no other calendar here uses it.
    cal.calendars.delete(PRIMARY);
    cal.addCalendar("vic@example.test", "Primary", "owner", true);
    await connect(vic);
    cal.userAdds(WORK, "e", event("Standup", 3));
    for (const member of [mia, vic]) {
      await h.as(member, "PATCH", "/api/calendar/google", { readCalendars: [{ id: WORK }] });
      await settle(member);
    }
    expect(h.db.prepare("SELECT count(*) FROM calendar_external_events WHERE owner = ?").pluck().get(ownerOf(mia))).toBeGreaterThan(0);
    const { tokenFilePath } = await import("../../calendar/google/token-files.js");
    const { listConnectedOwners } = await import("../../calendar/google/connections.js");
    const pending = (await h.as(mia, "POST", "/api/calendar/google/start", {})).body;

    expect((await h.operator("DELETE", `/api/people/${mia.userId}`)).status).toBe(200);
    // Nothing of hers is left, and nothing she began can be finished.
    for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
      expect(h.db.prepare(`SELECT count(*) FROM ${table} WHERE owner = ?`).pluck().get(ownerOf(mia)), table).toBe(0);
    }
    expect(fs.existsSync(tokenFilePath(h.home, ownerOf(mia)))).toBe(false);
    expect(auth.pendingOwner(pending.state)).toBeUndefined();
    expect(listConnectedOwners(h.db)).toEqual([ownerOf(vic)]);
    await vi.waitFor(() => expect(fake.calls.some((call) => call.url.pathname === "/revoke")).toBe(true));

    // Her sync does nothing: Google is not asked.
    const before = fake.calls.length;
    await sync.sync(ownerOf(mia));
    expect(fake.calls.length).toBe(before);
    // His own is as it was.
    expect((await status(vic)).body).toMatchObject({ connected: true, account: "vic@example.test" });
    expect(fs.existsSync(tokenFilePath(h.home, ownerOf(vic)))).toBe(true);
    expect(h.db.prepare("SELECT count(*) FROM calendar_external_events WHERE owner = ?").pluck().get(ownerOf(vic))).toBeGreaterThan(0);
  });

  it("deletes their scheduler settings from disk and no one else's, and is no error for someone who has none", async () => {
    const { configFile, ownerSettings, writeConfigText } = await import("../../calendar/runs/config.js");
    const gone = await h.join("file-gone@example.test", "collaborator", "ops", "File Gone");
    const none = await h.join("file-none@example.test", "collaborator", "ops", "File None");
    const folders = [path.dirname(configFile("@operator")), path.join(h.home, "state", "calendar")];
    const files = () => folders.flatMap((folder) => fs.readdirSync(folder)).sort();
    for (const owner of [ownerOf(gone), ownerOf(vic), "@operator"]) {
      writeConfigText(owner, "---\nstackLimit: 9\n---\nMornings are for writing.\n");
      // Reading them keeps the last good values, in the second folder.
      expect(ownerSettings(owner).stackLimit).toBe(9);
    }
    const [hers, longer] = [`user-${gone.userId}`, `user-${gone.userId}0`];
    // What a write cut short leaves, hers and that of someone whose id only begins like hers.
    for (const who of [hers, longer]) {
      fs.writeFileSync(path.join(folders[0]!, `${who}.md.tmp-1`), "");
      fs.writeFileSync(path.join(folders[1]!, `settings-${who}.json.tmp-1`), "");
    }
    const before = files();
    const ofHers = [`${hers}.md`, `${hers}.md.tmp-1`, `settings-${hers}.json`, `settings-${hers}.json.tmp-1`];
    expect(before).toEqual([
      ...ofHers, `${longer}.md.tmp-1`, `settings-${longer}.json.tmp-1`,
      "operator.md", "settings-operator.json", `user-${vic.userId}.md`, `settings-user-${vic.userId}.json`,
    ].sort());
    const { logger } = await import("../../shared/logger.js");
    const warned = vi.spyOn(logger, "warn");

    for (const member of [none, gone]) expect((await h.operator("DELETE", `/api/people/${member.userId}`)).status).toBe(200);
    expect(files()).toEqual(before.filter((name) => !ofHers.includes(name)));
    // Nor are they remembered: a file that cannot be used has only the defaults to fall back on.
    writeConfigText(ownerOf(gone), "---\nstackLimit: none\n---\n");
    expect(ownerSettings(ownerOf(gone)).stackLimit).toBe(5);
    expect(warned.mock.calls.flat().filter((line) => String(line).includes("[calendar]"))).toEqual([]);
    warned.mockRestore();
  });
});
