import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, startCalendar, stopCalendar,
} from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

/**
 * Which account is the operator's (call C60): chosen once when there is one owner account, chosen in Settings → Calendar
 * when there are several, and then its own-name calendar folds into `@operator`'s unless something typed is on it.
 */

// From source the template is not where `TEMPLATE_DIR` looks for it, which is for the built tree.
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let h: Harness;
let configFile: typeof import("../runs/config.js").configFile;
let account: typeof import("../operator-account.js");
let store: typeof import("../store.js");
let users: typeof import("../../accounts/users.js");
let sync: typeof import("../operator-account-sync.js");
let stopSync: () => void;
let ana: string;
let ben: string;
let cat: string;

const slot = (id: string): string => `user:${id}`;
const owners = () => ({ repair: (owner: string) => void h.repair.run(owner), request: (owner: string) => h.repair.request(owner) });

beforeAll(async () => {
  h = await startCalendar();
  account = await import("../operator-account.js");
  store = await import("../store.js");
  users = await import("../../accounts/users.js");
  configFile = (await import("../runs/config.js")).configFile;
  sync = await import("../operator-account-sync.js");
  const make = (name: string, instanceRole: "member" | "owner") =>
    users.createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  // The first owner account is the operator's by itself, and a second changes nothing.
  ana = make("ana", "owner");
  ben = make("ben", "owner");
  cat = make("cat", "member");
  stopSync = sync.startOperatorAccountSync({ db: () => h.db, repair: owners(), config: () => h.context.getConfig() });
}, 60_000);
afterAll(() => {
  stopSync();
  return stopCalendar();
});

beforeEach(() => {
  emptyCalendar(h.db);
  for (const table of ["calendar_series", "calendar_connections", "calendar_occurrences"]) h.db.prepare(`DELETE FROM ${table}`).run();
  h.db.prepare("DELETE FROM calendar_schedules WHERE owner <> '@operator'").run();
  h.db.prepare("DELETE FROM calendar_owners WHERE owner <> '@operator'").run();
  h.db.prepare("DELETE FROM todo_people").run();
  for (const id of [ana, ben]) fs.rmSync(configFile(slot(id)), { force: true });
  for (const id of [ana, ben]) users.updateUser(h.db, id, { instanceRole: "owner", status: "active" });
  h.db.prepare("DELETE FROM calendar_operator_account").run();
});

const reconcile = (): void => account.reconcile(h.db, owners(), h.context.getConfig());
const turnOnOwn = (id: string): void => store.updateOwnerSettings(h.db, slot(id), { enabled: true }, h.context.getConfig());
const ownOn = (id: string): boolean => store.readCalendarOwner(h.db, slot(id))?.enabled === true;
const blocksOn = (owner: string): number => h.db.prepare("SELECT COUNT(*) FROM calendar_work_blocks WHERE owner = ?").pluck().get(owner) as number;

async function personOf(todoId: string, id: string): Promise<void> {
  const { writeTodoPerson } = await import("../../work-items/todo-people.js");
  writeTodoPerson(h.db, todoId, slot(id), "@operator", at(MONDAY, "08:00"));
}


const W = "zebrafish";
async function words() {
  const changes = await import("../changes.js"), ps = await import("../placement-store.js"), range = await import("../range.js"), rep = await import("../privacy/calendar-replies.js"), vis = await import("../privacy/readable.js"), undo = await import("../undo-change.js"), log = await import("../change-log.js");
  const own = slot(ana), author = { actor: "x", source: "tool" as const };
  const given = (boards: string[]) => ({ words: W, boards });
  const block = (id: string) => ({ id, owner: own, title: null, start: at(MONDAY, "12:00"), end: at(MONDAY, "13:00"), allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, createdBy: "x", reason: null });
  const add = (id: string, boards = ["home"]) => changes.commitChangeSet(h.db, own, author, (set) => ps.writeBusy(h.db, set, block(id) as never, new Map([["title", given(boards)]])));
  const addDay = () => changes.commitChangeSet(h.db, own, author, (set) => ps.writeOverride(h.db, set, { owner: own, date: "2027-01-05", kind: "off", ranges: [], reason: null, createdBy: "x" } as never, new Map([["reason", given(["home"])]])));
  const seen = (slots: string[], owner = own) => JSON.stringify(rep.calendarReply(h.db, new vis.Visibility(h.db, { kind: "person", slots } as never), range.calendarView(h.db, owner, { from: Date.parse(at(MONDAY, "00:00")), to: Date.parse(at("2027-01-18", "00:00")) }, h.context.getConfig()))).includes(W);
  const live = () => h.db.prepare("SELECT owner, entity, words FROM calendar_private_words WHERE side = 'live'").all();
  return { changes, ps, vis, undo, log, own, add, addDay, seen, live };
}
const view = () => { const v = account.viewOperatorAccount(h.db, h.context.getConfig()); return [v.state, ...v.keptFor]; };
beforeEach(() => { h.db.prepare("DELETE FROM calendar_private_words").run(); clearPrivacy(h.db); makePrivate(h.db, "home"); makePrivate(h.db, "attic", { personalOwner: slot(ana) }); });

it("held words on the own-name calendar count as typed, through choose, unset and replace", async () => {
  const w = await words(); turnOnOwn(ana); w.add("b1"); w.addDay();
  expect(h.db.prepare("SELECT title FROM calendar_busy_blocks").pluck().all()).toEqual([null]);
  const before = w.live(); expect(before).toHaveLength(2);
  account.setOperatorAccount(h.db, ana, "@operator"); reconcile(); reconcile();
  expect(ownOn(ana)).toBe(true); expect(view()).toEqual(["kept", "busy time", "changed days"]);
  expect(w.live()).toEqual(before);
  expect(w.seen([w.own, "@operator"])).toBe(true); expect(w.seen([slot(cat)])).toBe(false);
  // nothing of it on the operator's calendar, whoever reads
  expect(w.seen([w.own, "@operator"], "@operator")).toBe(false);
  store.updateOwnerSettings(h.db, w.own, { enabled: false }, h.context.getConfig());
  expect(view()[0]).toBe("kept"); expect(account.refusesTurningOn(h.db, w.own, h.context.getConfig())).toBe(false);
  account.setOperatorAccount(h.db, ben, "@operator"); reconcile(); expect(w.live()).toEqual(before);
  account.setOperatorAccount(h.db, null, "@operator"); reconcile(); expect(w.live()).toEqual(before); expect(w.seen([slot(cat)])).toBe(false);
});
it("a day's private reason alone keeps it", async () => {
  const w = await words(); turnOnOwn(ana); w.addDay(); account.setOperatorAccount(h.db, ana, "@operator"); reconcile(); expect(view()).toEqual(["kept", "changed days"]); expect(ownOn(ana)).toBe(true);
});
it("deleted before the fold, undone after it: not stranded", async () => {
  const w = await words(); turnOnOwn(ana); w.add("b2"); w.changes.commitChangeSet(h.db, w.own, { actor: "x", source: "web" }, (set) => w.ps.deleteBusy(h.db, set, w.ps.readBusy(h.db, "b2")!));
  account.setOperatorAccount(h.db, ana, "@operator"); reconcile(); expect(view()).toEqual(["merged"]); expect(ownOn(ana)).toBe(false);
  const del = h.db.prepare("SELECT id FROM calendar_changes WHERE entity='busy' AND after IS NULL ORDER BY rowid DESC").pluck().get() as string;
  const change = w.log.readChange(h.db, del)!;
  w.undo.undoChange(h.db, change, { author: { actor: "x", source: "web" }, actor: "x", placing: { config: h.context.getConfig(), now: Date.parse(at(MONDAY, "08:00")) }, schedule: (() => { throw new Error("no"); }) as never });
  expect(w.live()).toHaveLength(1); expect(view()).toEqual(["kept", "busy time"]); expect(account.refusesTurningOn(h.db, w.own, h.context.getConfig())).toBe(false);
  expect(w.seen([w.own, "@operator"])).toBe(true); expect(w.seen([slot(cat)])).toBe(false);
});
it("deleting or demoting the account reveals nothing", async () => {
  const w = await words(); const dee = users.createUser(h.db, { email: "dee@example.test", displayName: "dee", passwordHash: null, createdBy: "@operator", instanceRole: "owner" }).id;
  turnOnOwn(ana); w.add("b3", ["attic"]); account.setOperatorAccount(h.db, ana, "@operator"); reconcile();
  expect(w.seen([w.own, "@operator"])).toBe(true); expect(w.seen([slot(ben), "@operator"])).toBe(false);
  users.updateUser(h.db, ana, { instanceRole: "member" }); reconcile();
  expect(w.seen([w.own])).toBe(true); expect(w.seen([slot(ben), "@operator"])).toBe(false); expect(w.seen([slot(cat)])).toBe(false);
  expect(h.db.prepare("SELECT title FROM calendar_busy_blocks WHERE id='b3'").pluck().get()).toBeNull();
  users.updateUser(h.db, ana, { status: "disabled" }); for (const s of [[w.own], ["@operator"], [slot(ben), "@operator"]]) expect(w.seen(s)).toBe(false);
  void dee;
});
it("upcoming gives none of them, and the in-app notice's own words", async () => {
  const w = await words(); const { CalendarNotices } = await import("../notices.js");
  for (const o of ["@operator", w.own]) { fs.mkdirSync(configFile(o).replace(/[^/]+$/, ""), { recursive: true }); fs.writeFileSync(configFile(o), "---\nnotify:\n  blockStart: true\n  dailyPlan: true\n---\n"); }
  await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200); turnOnOwn(ana);
  w.add("b4"); w.addDay(); w.changes.commitChangeSet(h.db, "@operator", { actor: "x", source: "tool" }, (set) => w.ps.writeBusy(h.db, set, { ...w.ps.readBusy(h.db, "b4")!, id: "b5", owner: "@operator" }, new Map([["title", { words: W, boards: ["home"] }]])));
  makePrivate(h.db, "vault", { personalOwner: slot(cat) });
  const open = await planned("Open work", { estimateMin: 60 }, {}); await settle();
  const hidden = await planned(W + " secret", { estimateMin: 60 }, {}); h.db.prepare("UPDATE work_items SET department='vault' WHERE id=?").run(hidden); await settle(); h.repair.run("@operator");
  const emitted: any[] = []; let now = Date.parse(at(MONDAY, "08:00")); const n = new CalendarNotices({ config: () => h.context.getConfig() as never, emit: (e: unknown) => void emitted.push(e), now: () => now, setTimer: () => 0, clearTimer: () => undefined });
  const up = n.upcoming("@operator"); expect(up.length).toBeGreaterThan(1); expect(JSON.stringify(up)).not.toContain(W); expect(JSON.stringify(up)).toContain("Busy"); expect(JSON.stringify(up)).toContain("Open work"); expect(JSON.stringify(n.upcoming(w.own))).not.toContain(W);
  const first = up[0]!; now = Date.parse(first.dueAt); n.tick(); const told = emitted.filter((e) => e.owner === "@operator").map((e) => e.notice); const { dueAt: _d, ...same } = first; expect(told).toContainEqual(same); void open;
});
