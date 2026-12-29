import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, startCalendar, stopCalendar,
} from "./placement-harness.js";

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

describe("choosing the operator's account", () => {
  it("chooses the only owner account by itself, once", () => {
    users.updateUser(h.db, ben, { instanceRole: "member" });
    expect(account.operatorAccountOf(h.db)).toBe(ana);
    // Stored, so a second owner never unsets it.
    users.updateUser(h.db, ben, { instanceRole: "owner" });
    expect(account.operatorAccountOf(h.db)).toBe(ana);
  });

  it("leaves it unset with two owner accounts until one is chosen", () => {
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
    account.setOperatorAccount(h.db, ben, "@operator");
    expect(account.operatorAccountOf(h.db)).toBe(ben);
  });

  it("is not chosen again by itself after it was unset", () => {
    users.updateUser(h.db, ben, { instanceRole: "member" });
    account.setOperatorAccount(h.db, null, "@operator");
    users.updateUser(h.db, ben, { instanceRole: "owner" });
    users.updateUser(h.db, ben, { instanceRole: "member" });
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
  });

  it("tells never chosen, unset on purpose and lapsed apart, which the calendar reads alike", () => {
    expect(account.readOperatorChoice(h.db).state).toBe("never");
    account.setOperatorAccount(h.db, null, "@operator");
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "unset", chosenBy: "@operator" });
    account.setOperatorAccount(h.db, ana, "@operator");
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "chosen", accountId: ana });
    users.updateUser(h.db, ana, { instanceRole: "member" });
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "lapsed", accountId: ana });
    for (const state of ["never", "unset", "lapsed"]) expect(state).not.toBe("chosen");
    expect(account.standsForOperator(h.db, slot(ana))).toBe(false);
  });

  it("is for one account only", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    expect([ana, ben, cat].map((id) => account.standsForOperator(h.db, slot(id)))).toEqual([true, false, false]);
    expect(account.standsForOperator(h.db, "@operator")).toBe(false);
  });

  it("refuses an account that is not an active owner", () => {
    expect(() => account.setOperatorAccount(h.db, cat, "@operator")).toThrow(account.NotAnOwnerError);
    users.updateUser(h.db, ben, { status: "disabled" });
    expect(() => account.setOperatorAccount(h.db, ben, "@operator")).toThrow(account.NotAnOwnerError);
  });

  it("reads as unset once the chosen account is no longer an active owner, and as set again with the role", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    users.updateUser(h.db, ana, { instanceRole: "member" });
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
    users.updateUser(h.db, ana, { instanceRole: "owner" });
    expect(account.operatorAccountOf(h.db)).toBe(ana);
    users.updateUser(h.db, ana, { status: "disabled" });
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
  });
});

describe("a choice that lapsed", () => {
  it("keeps its row and does not hand the account to the one owner left", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    users.updateUser(h.db, ana, { instanceRole: "member" });
    users.updateUser(h.db, ana, { status: "disabled" });
    // Ben is now the only active owner, and the row still exists, so he is not chosen.
    expect(account.chooseOnlyOwner(h.db)).toBe(false);
    users.updateUser(h.db, ben, { status: "active" });
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "lapsed", accountId: ana, chosenBy: "@operator" });
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
    expect(account.standsForOperator(h.db, slot(ben))).toBe(false);
    const row = h.db.prepare("SELECT user_id AS userId, chosen_at AS chosenAt FROM calendar_operator_account WHERE id = 1").get() as { userId: string; chosenAt: string };
    expect(row.userId).toBe(ana);
    expect(row.chosenAt).toBeTruthy();
  });
});

describe("confirmed_at, kept for a later reader", () => {
  const confirm = (): void => { h.db.prepare("UPDATE calendar_operator_account SET confirmed_at = '2027-01-01T00:00:00.000Z' WHERE id = 1").run(); };
  const confirmedAt = (): string | null => h.db.prepare("SELECT confirmed_at FROM calendar_operator_account WHERE id = 1").pluck().get() as string | null;

  it("is cleared by a change of account and by an unset", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    confirm();
    account.setOperatorAccount(h.db, ben, "@operator");
    expect(confirmedAt()).toBeNull();
    confirm();
    account.setOperatorAccount(h.db, null, "@operator");
    expect(confirmedAt()).toBeNull();
  });

  it("is kept by choosing the same account again, by a demotion and by reconcile", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    confirm();
    account.setOperatorAccount(h.db, ana, "@operator");
    expect(confirmedAt()).toBe("2027-01-01T00:00:00.000Z");
    reconcile();
    expect(confirmedAt()).toBe("2027-01-01T00:00:00.000Z");
    users.updateUser(h.db, ana, { instanceRole: "member" });
    reconcile();
    expect(confirmedAt()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("is what the route says, with who chose and when, once somebody confirms (call C79)", async () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    expect(await expectStatus(call("GET", "/api/calendar/operator-account"), 200)).toMatchObject({ choice: "chosen", confirmed: false, confirmedAt: null, chosenBy: "@operator" });
    confirm();
    expect(await expectStatus(call("GET", "/api/calendar/operator-account"), 200)).toMatchObject({
      choice: "chosen", confirmed: true, confirmedAt: "2027-01-01T00:00:00.000Z", chosenBy: "@operator",
    });
  });
});

describe("the calendar file a calendar is given", () => {
  it("is known by its hash, and the template of today is among them", () => {
    const template = fs.readFileSync(new URL("../../../template/calendar.md", import.meta.url), "utf-8");
    // Fails when `template/calendar.md` changes until the hash of the old one stays in SHIPPED_CALENDAR_FILES and the new one is added.
    expect(account.SHIPPED_CALENDAR_FILES).toContain(account.hashOfCalendarFile(template));
  });

  it("does not take a file made from an earlier template for one that was changed", async () => {
    const earlier = "Rules as an earlier release shipped them.\n";
    const shipped = account.SHIPPED_CALENDAR_FILES;
    (shipped as string[]).push(account.hashOfCalendarFile(earlier));
    try {
      turnOnOwn(ana);
      (await import("../runs/config.js")).writeConfigText(slot(ana), earlier);
      expect(account.typedOnCalendar(h.db, slot(ana), h.context.getConfig())).toEqual([]);
    } finally {
      (shipped as string[]).pop();
    }
  });
});

describe("when only the own-name calendar plans", () => {
  const operatorOff = (): void => void store.updateOwnerSettings(h.db, "@operator", { enabled: false }, h.context.getConfig());
  const operatorOn = (): boolean => store.readCalendarOwner(h.db, "@operator")?.enabled === true;
  afterEach(() => void store.updateOwnerSettings(h.db, "@operator", { enabled: true }, h.context.getConfig()));

  it("does not choose a lone owner by itself, for nobody would be planned", () => {
    users.updateUser(h.db, ben, { instanceRole: "member" });
    h.db.prepare("DELETE FROM calendar_operator_account").run();
    turnOnOwn(ana);
    operatorOff();
    expect(account.chooseOnlyOwner(h.db)).toBe(false);
    expect(account.readOperatorChoice(h.db).state).toBe("never");
    store.updateOwnerSettings(h.db, "@operator", { enabled: true }, h.context.getConfig());
    expect(account.chooseOnlyOwner(h.db)).toBe(true);
  });

  it("is said before the choice, and choosing by hand turns @operator's calendar on", async () => {
    turnOnOwn(ana);
    operatorOff();
    const before = await expectStatus(call("GET", "/api/calendar/operator-account"), 200);
    expect(before.choices).toEqual(expect.arrayContaining([expect.objectContaining({ id: ana, turnsOnOperator: true }), expect.objectContaining({ id: ben, turnsOnOperator: false })]));
    // As the ordinary switch turns a calendar on, so it has its settings file, made now and not found from before.
    fs.rmSync(configFile("@operator"), { force: true });
    expect(fs.existsSync(configFile("@operator"))).toBe(false);
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: ana }), 200);
    expect(operatorOn()).toBe(true);
    expect(ownOn(ana)).toBe(false);
    expect(fs.existsSync(configFile("@operator"))).toBe(true);
  });

  it("is recorded as chosen by itself, and an unset leaves @operator's on and brings the own-name calendar back", async () => {
    users.updateUser(h.db, ben, { instanceRole: "member" });
    h.db.prepare("DELETE FROM calendar_operator_account").run();
    turnOnOwn(ana);
    operatorOff();
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: ana }), 200);
    expect(operatorOn()).toBe(true);
    expect(ownOn(ana)).toBe(false);
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: null }), 200);
    // Somebody who had a working calendar has one, and `@operator`'s stays on.
    expect(ownOn(ana)).toBe(true);
    expect(operatorOn()).toBe(true);
  });

  it("records auto for a choice it makes itself", () => {
    users.updateUser(h.db, ben, { instanceRole: "member" });
    h.db.prepare("DELETE FROM calendar_operator_account").run();
    expect(account.chooseOnlyOwner(h.db)).toBe(true);
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "chosen", chosenBy: "auto" });
  });

  it("does not fold the own-name calendar while @operator's is off, and turns nothing on", () => {
    turnOnOwn(ana);
    account.setOperatorAccount(h.db, ana, "@operator");
    operatorOff();
    reconcile();
    expect(ownOn(ana)).toBe(true);
    expect(operatorOn()).toBe(false);
  });
});

describe("an own-name calendar that is off and stays off", () => {
  const view = () => account.viewOperatorAccount(h.db, h.context.getConfig());

  it("says so when the choice did not turn it off, before the press and once the choice has lapsed", () => {
    // Both calendars off but `@operator`'s, which is on: the account's was never on, so ending the choice brings nothing back.
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(ownOn(ana)).toBe(false);
    expect(view()).toMatchObject({ accountId: ana, ownCalendarStaysOff: true });
    users.updateUser(h.db, ana, { instanceRole: "member" });
    reconcile();
    expect(view()).toMatchObject({ accountId: null, lapsed: true, ownCalendarStaysOff: true });
  });

  it("does not say it when the choice turned the calendar off, for choosing nobody brings it back", () => {
    turnOnOwn(ana);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(ownOn(ana)).toBe(false);
    expect(view()).toMatchObject({ accountId: ana, ownCalendarStaysOff: false });
    account.setOperatorAccount(h.db, null, "@operator");
    reconcile();
    expect(ownOn(ana)).toBe(true);
    expect(view().ownCalendarStaysOff).toBe(false);
  });

  it("is not said of a deleted account", () => {
    const dee = users.createUser(h.db, { email: `dee${Math.random()}@example.test`, displayName: "dee", passwordHash: null, createdBy: "@operator", instanceRole: "owner" }).id;
    account.setOperatorAccount(h.db, dee, "@operator");
    users.deleteUser(h.db, dee);
    expect(view()).toMatchObject({ lapsed: true, ownCalendarStaysOff: false });
  });
});

describe("turning the chosen account's own-name calendar on directly", () => {
  const config = () => h.context.getConfig();

  it("is refused when nothing typed is on it, and is not once the choice has ended", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(account.refusesTurningOn(h.db, slot(ana), config())).toBe(true);
    expect(account.refusesTurningOn(h.db, slot(ben), config())).toBe(false);
    expect(account.refusesTurningOn(h.db, "@operator", config())).toBe(false);
    account.setOperatorAccount(h.db, null, "@operator");
    expect(account.refusesTurningOn(h.db, slot(ana), config())).toBe(false);
  });

  it("is allowed with something typed on it, so a kept calendar can be got back to", () => {
    turnOnOwn(ana);
    h.db.prepare("INSERT INTO calendar_busy_blocks (id, owner, title, \"start\", \"end\", all_day, created_by, created_at, updated_at) VALUES ('bsy_k', ?, 'Dentist', ?, ?, 0, 'x', ?, ?)")
      .run(slot(ana), at(MONDAY, "12:00"), at(MONDAY, "13:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    store.updateOwnerSettings(h.db, slot(ana), { enabled: false }, config());
    expect(account.refusesTurningOn(h.db, slot(ana), config())).toBe(false);
    store.updateOwnerSettings(h.db, slot(ana), { enabled: true }, config());
    expect(ownOn(ana)).toBe(true);
  });

  it("keeps reading kept when the calendar is turned off, and a turn back on stays on after the next reconcile", () => {
    turnOnOwn(ana);
    h.db.prepare("INSERT INTO calendar_busy_blocks (id, owner, title, \"start\", \"end\", all_day, created_by, created_at, updated_at) VALUES ('bsy_off', ?, 'Dentist', ?, ?, 0, 'x', ?, ?)")
      .run(slot(ana), at(MONDAY, "12:00"), at(MONDAY, "13:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    store.updateOwnerSettings(h.db, slot(ana), { enabled: false }, config());
    expect(account.viewOperatorAccount(h.db, config())).toMatchObject({ state: "kept", keptFor: ["busy time"], ownCalendarOn: false });
    reconcile();
    expect(ownOn(ana)).toBe(false);
    expect(account.viewOperatorAccount(h.db, config()).state).toBe("kept");
    expect(account.refusesTurningOn(h.db, slot(ana), config())).toBe(false);
    store.updateOwnerSettings(h.db, slot(ana), { enabled: true }, config());
    reconcile();
    expect(ownOn(ana)).toBe(true);
    expect(account.viewOperatorAccount(h.db, config())).toMatchObject({ state: "kept", ownCalendarOn: true });
  });

  it("still reads merged for a calendar that was folded, and has nothing typed", () => {
    turnOnOwn(ana);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(account.viewOperatorAccount(h.db, config())).toMatchObject({ state: "merged", keptFor: [], ownCalendarOn: false });
  });

  it("lets turning off through the settings route, whoever the account is", async () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    store.updateOwnerSettings(h.db, "@operator", { enabled: true }, config());
    // The refusal itself is asked of a signed-in owner in accounts/__tests__/operator-account-settings.test.ts.
  });
});

describe("deleting an account", () => {
  const owner = (name: string): string =>
    users.createUser(h.db, { email: `${name}${Math.random()}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole: "owner" }).id;

  it("chooses the owner that is left when nobody had been chosen", () => {
    const dee = owner("dee");
    users.updateUser(h.db, ana, { instanceRole: "member" });
    expect(account.readOperatorChoice(h.db).state).toBe("never");
    users.deleteUser(h.db, dee);
    expect(account.operatorAccountOf(h.db)).toBe(ben);
  });

  it("does not hand a lapsed choice to the owner that is left", () => {
    const dee = owner("dee");
    users.updateUser(h.db, ana, { instanceRole: "member" });
    account.setOperatorAccount(h.db, dee, "@operator");
    users.deleteUser(h.db, dee);
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "lapsed", accountId: dee });
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
  });

  it("does not turn a deleted account's calendar back on at the next choice", () => {
    const dee = owner("dee");
    turnOnOwn(dee);
    account.setOperatorAccount(h.db, dee, "@operator");
    reconcile();
    expect(ownOn(dee)).toBe(false);
    users.deleteUser(h.db, dee);
    account.setOperatorAccount(h.db, ben, "@operator");
    reconcile();
    expect(ownOn(dee)).toBe(false);
    expect(h.db.prepare("SELECT own_off_user_id FROM calendar_operator_account WHERE id = 1").pluck().get()).toBeNull();
  });
});

describe("the route", () => {
  it("is read and set by an owner, and says who may be chosen", async () => {
    const before = await expectStatus(call("GET", "/api/calendar/operator-account"), 200);
    expect(before).toMatchObject({ accountId: null, state: "unset" });
    expect(before.choices.map((choice: { id: string }) => choice.id).sort()).toEqual([ana, ben].sort());
    const after = await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: ana }), 200);
    expect(after).toMatchObject({ accountId: ana, state: "merged" });
    expect(await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: null }), 200)).toMatchObject({ accountId: null, state: "unset" });
  });

  it("records who chose: the signed-in account's slot, and for the gateway token its own word", async () => {
    const { chosenBy } = await import("../operator-account-routes.js");
    expect(chosenBy({ kind: "person", slot: slot(ben), operator: true, actor: "x" })).toBe(slot(ben));
    expect(chosenBy({ kind: "person", slot: "@operator", operator: true, actor: "x" })).toBe("gateway-token");
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: ana }), 200);
    expect(account.readOperatorChoice(h.db)).toMatchObject({ state: "chosen", chosenBy: "gateway-token" });
  });

  it("refuses an account that cannot be chosen, and a body that is not one", async () => {
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: cat }), 400);
    await expectStatus(call("PATCH", "/api/calendar/operator-account", { accountId: 7 }), 400);
  });

  it("is never set by an agent session, and not read by one either", async () => {
    const identity = await import("../../mcp/identity.js");
    const { id } = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    };
    const refused = await call("PATCH", "/api/calendar/operator-account", { accountId: ana }, headers);
    expect([refused.status, refused.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    expect((await call("GET", "/api/calendar/operator-account", undefined, headers)).status).toBe(403);
    expect(account.operatorAccountOf(h.db)).toBeUndefined();
  });
});

describe("folding the own-name calendar in", () => {
  it("releases its blocks, turns it off, and puts the Todo on @operator's calendar", async () => {
    turnOnOwn(ana);
    const todo = await planned("Write the report", { estimateMin: 60 });
    await personOf(todo, ana);
    h.repair.run(slot(ana));
    expect(blocksOn(slot(ana))).toBeGreaterThan(0);

    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    // No block is left on a calendar that is turned off.
    expect(ownOn(ana)).toBe(false);
    expect(blocksOn(slot(ana))).toBe(0);
    h.repair.run("@operator");
    expect((await blocksOf(todo)).length).toBeGreaterThan(0);
    expect(account.viewOperatorAccount(h.db, h.context.getConfig()).state).toBe("merged");
  });

  const heldOf = (todoId: string): Array<{ owner: string; start: string; end: string }> =>
    h.db.prepare("SELECT owner, \"start\" AS start, \"end\" AS end FROM calendar_work_blocks WHERE todo_id = ? ORDER BY \"start\"").all(todoId) as Array<{ owner: string; start: string; end: string }>;

  async function withBlockPlacedByHand(title = "Call the bank", fields: Record<string, unknown> = {}, hand: { id: string; from: string; to: string } = { id: "blk_hand", from: "15:00", to: "16:00" }): Promise<string> {
    turnOnOwn(ana);
    const todo = await planned(title, { estimateMin: 60 }, fields);
    await personOf(todo, ana);
    h.db.prepare("INSERT INTO calendar_work_blocks (id, todo_id, owner, \"start\", \"end\", source, pinned, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'person', 1, 'Placed by hand', ?, ?)")
      .run(hand.id, todo, slot(ana), at(MONDAY, hand.from), at(MONDAY, hand.to), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    h.repair.run(slot(ana));
    return todo;
  }

  it("keeps what was placed by hand where it is, through the choice, later sweeps and an unset, and plans the work once", async () => {
    const todo = await withBlockPlacedByHand();
    const kept = { owner: slot(ana), start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") };
    expect(heldOf(todo)).toContainEqual(kept);

    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    // It is typed, so the calendar stays on, and the block is where it was.
    expect(ownOn(ana)).toBe(true);
    expect(account.viewOperatorAccount(h.db, h.context.getConfig())).toMatchObject({ state: "kept", keptFor: ["hand-placed blocks"] });
    expect(heldOf(todo)).toContainEqual(kept);

    // The hour it holds is the hour of work the Todo asks for, so `@operator`'s calendar plans none of it again.
    h.repair.run("@operator");
    h.repair.run(slot(ana));
    reconcile();
    expect(heldOf(todo)).toEqual([kept]);

    account.setOperatorAccount(h.db, null, "@operator");
    reconcile();
    h.repair.run(slot(ana));
    expect(heldOf(todo)).toContainEqual(kept);
  });

  it("keeps a block placed by hand on a Todo nobody auto-schedules, and plans other work around it", async () => {
    turnOnOwn(ana);
    // Dragged onto the grid: no auto-schedule, no estimate, no due date, so `@operator`'s calendar does not list it.
    const plain = await createTodo({ title: "Call the bank" });
    await personOf(plain, ana);
    h.db.prepare("INSERT INTO calendar_work_blocks (id, todo_id, owner, \"start\", \"end\", source, pinned, reason, created_at, updated_at) VALUES ('blk_plain', ?, ?, ?, ?, 'person', 1, 'Placed by hand', ?, ?)")
      .run(plain, slot(ana), at(MONDAY, "15:00"), at(MONDAY, "16:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    const long = await planned("Write the book", { estimateMin: 600 });
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    h.repair.run("@operator");
    h.repair.run(slot(ana));
    expect(heldOf(plain)).toEqual([{ owner: slot(ana), start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") }]);
    const over = heldOf(long).filter((block) => block.owner === "@operator" && block.start < at(MONDAY, "16:00") && block.end > at(MONDAY, "15:00"));
    expect(over).toEqual([]);
  });

  it("does not list as unscheduled a Todo whose time is kept by hand on the other calendar", async () => {
    const todo = await withBlockPlacedByHand();
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    h.repair.run("@operator");
    const listed = (await expectStatus(call("GET", `/api/calendar?owner=%40operator&from=${MONDAY}&to=2027-01-10`), 200)).unscheduled as Array<{ todoId: string }>;
    expect(listed.find((item) => item.todoId === todo)).toBeUndefined();
  });

  it("says when a Todo kept by hand on the other calendar is next planned, on a deadline and on an overdue row", async () => {
    const due = await withBlockPlacedByHand("Call the bank", { dueAt: at("2027-01-08", "17:00") });
    const late = await withBlockPlacedByHand("Pay the invoice", { dueAt: at("2027-01-03", "17:00") }, { id: "blk_late", from: "11:00", to: "12:00" });
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    h.repair.run("@operator");
    const read = await expectStatus(call("GET", `/api/calendar?owner=%40operator&from=${MONDAY}&to=2027-01-10`), 200) as { deadlines: Array<{ todoId: string; nextBlock: string | null }>; overdue: Array<{ todoId: string; nextBlock: string | null }> };
    expect(read.deadlines.find((row) => row.todoId === due)?.nextBlock).toBe(at(MONDAY, "15:00"));
    expect(read.overdue.find((row) => row.todoId === late)?.nextBlock).toBe(at(MONDAY, "11:00"));
  });

  it("counts a block as held elsewhere only for a Todo that is open and is @operator's now", async () => {
    turnOnOwn(ana);
    const put = (id: string, todo: string): void => void h.db.prepare("INSERT INTO calendar_work_blocks (id, todo_id, owner, \"start\", \"end\", source, pinned, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'person', 1, 'Placed by hand', ?, ?)")
      .run(id, todo, slot(ana), at(MONDAY, "15:00"), at(MONDAY, "16:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00"));
    const mine = await createTodo({ title: "Mine" });
    const done = await createTodo({ title: "Done" });
    const bens = await createTodo({ title: "Ben's" });
    for (const [todo, who] of [[mine, ana], [done, ana], [bens, ben]] as const) await personOf(todo, who);
    put("blk_mine", mine); put("blk_done", done); put("blk_bens", bens);
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(done);
    account.setOperatorAccount(h.db, ana, "@operator");
    const { buildSnapshot } = await import("../snapshot.js");
    const held = buildSnapshot(h.db, "@operator", h.context.getConfig()).snapshot.elsewhere?.map((block) => block.id);
    expect(held).toEqual(["blk_mine"]);
  });

  it("does not count one as held elsewhere once all of it is marked done ahead of its time", async () => {
    await withBlockPlacedByHand();
    account.setOperatorAccount(h.db, ana, "@operator");
    const { buildSnapshot } = await import("../snapshot.js");
    const held = () => buildSnapshot(h.db, "@operator", h.context.getConfig()).snapshot.elsewhere?.map((block) => block.id);
    expect(held()).toEqual(["blk_hand"]);
    h.db.prepare("UPDATE calendar_work_blocks SET done_min = 60 WHERE id = 'blk_hand'").run();
    expect(held()).toEqual([]);
  });

  it("keeps it too, with other typed rows on the calendar", async () => {
    const todo = await withBlockPlacedByHand();
    insertBusy(slot(ana), 0);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    h.repair.run(slot(ana));
    expect(heldOf(todo)).toContainEqual({ owner: slot(ana), start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") });
  });

  it("releases what the placer put there, and a closed Todo's blocks", async () => {
    turnOnOwn(ana);
    const todo = await planned("Write the report", { estimateMin: 60 });
    await personOf(todo, ana);
    h.repair.run(slot(ana));
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(todo);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(heldOf(todo).filter((block) => block.owner === slot(ana))).toEqual([]);
  });

  it("keeps what a person placed there for a Todo done since", async () => {
    const todo = await withBlockPlacedByHand();
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(todo);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(heldOf(todo)).toContainEqual({ owner: slot(ana), start: at(MONDAY, "15:00"), end: at(MONDAY, "16:00") });
  });

  it("does nothing to another owner account's calendar", async () => {
    turnOnOwn(ana);
    turnOnOwn(ben);
    const todo = await planned("Plan the week", { estimateMin: 30 });
    await personOf(todo, ben);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(ownOn(ben)).toBe(true);
    expect(ownOn(ana)).toBe(false);
  });

  const typed: Array<[string, (owner: string) => void, string]> = [
    ["busy time", (owner) => insertBusy(owner, 0), "busy time"],
    ["a day off", (owner) => insertBusy(owner, 1), "days off"],
    ["a changed day", (owner) => void h.db.prepare("INSERT INTO calendar_day_overrides (owner, date, kind, ranges, created_by, created_at) VALUES (?, ?, 'off', '[]', 'x', ?)").run(owner, MONDAY, at(MONDAY, "08:00")), "changed days"],
    ["a repeating Todo", (owner) => void h.db.prepare("INSERT INTO calendar_series (id, owner, board, template, rule, kind, starts_on, owed_from, created_by, created_at, updated_at) VALUES ('ser_a', ?, 'general', '{}', '{}', 'must_do', ?, ?, 'x', ?, ?)").run(owner, MONDAY, MONDAY, at(MONDAY, "08:00"), at(MONDAY, "08:00")), "repeating Todos"],
    ["a hand-placed block", (owner) => void h.db.prepare("INSERT INTO calendar_work_blocks (id, todo_id, owner, \"start\", \"end\", source, pinned, reason, created_at, updated_at) VALUES ('blk_a', 'TST-1', ?, ?, ?, 'person', 1, 'Placed by hand', ?, ?)").run(owner, at(MONDAY, "10:00"), at(MONDAY, "11:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00")), "hand-placed blocks"],
    ["a time zone you set", (owner) => store.setOwnerTimeZone(h.db, owner, "Asia/Tokyo"), "a time zone you set"],
    ["work marked done", (owner) => void h.db.prepare("INSERT INTO calendar_work_blocks (id, todo_id, owner, \"start\", \"end\", source, pinned, done_min, reason, created_at, updated_at) VALUES ('blk_done', 'TST-1', ?, ?, ?, 'placer', 0, 20, 'x', ?, ?)").run(owner, at(MONDAY, "10:00"), at(MONDAY, "11:00"), at(MONDAY, "08:00"), at(MONDAY, "08:00")), "work marked done"],
    ["a Google connection", (owner) => void h.db.prepare("INSERT INTO calendar_connections (owner, provider, account, status) VALUES (?, 'google', 'a@example.test', 'ok')").run(owner), "a Google connection"],
    ["a schedule you changed", (owner) => void h.db.prepare("UPDATE calendar_schedules SET weekly = '{\"mon\":[[\"10:00\",\"12:00\"]]}' WHERE owner = ? AND name = 'Work hours'").run(owner), "schedules you changed"],
    ["a schedule you added", (owner) => void h.db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES ('sch_x', ?, 'Mornings', NULL, '{}', ?, ?)").run(owner, at(MONDAY, "08:00"), at(MONDAY, "08:00")), "schedules you changed"],
    ["a calendar file you changed", async (owner) => void (await import("../runs/config.js")).writeConfigText(owner, "My own rules.\n"), "a calendar file you changed"],
  ];

  function insertBusy(owner: string, allDay: number): void {
    h.db.prepare("INSERT INTO calendar_busy_blocks (id, owner, title, \"start\", \"end\", all_day, created_by, created_at, updated_at) VALUES (?, ?, 'Dentist', ?, ?, ?, 'x', ?, ?)")
      .run(`bsy_${Math.random()}`, owner, at(MONDAY, "12:00"), at(MONDAY, "13:00"), allDay, at(MONDAY, "08:00"), at(MONDAY, "08:00"));
  }

  it.each(typed)("keeps the own-name calendar on for %s, and says why", async (_name, put, label) => {
    turnOnOwn(ana);
    await put(slot(ana));
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    expect(ownOn(ana)).toBe(true);
    expect(account.viewOperatorAccount(h.db, h.context.getConfig())).toMatchObject({ accountId: ana, state: "kept", keptFor: [label] });
  });

  it("does not count the schedules, the file or the zone a turned-on calendar was given", async () => {
    turnOnOwn(ana);
    const template = fs.readFileSync(new URL("../../../template/calendar.md", import.meta.url), "utf-8");
    (await import("../runs/config.js")).writeConfigText(slot(ana), template);
    expect(account.typedOnCalendar(h.db, slot(ana), h.context.getConfig())).toEqual([]);
  });

  it("turns the calendar back on when the account is unset, replaced or demoted", () => {
    for (const undo of [
      () => account.setOperatorAccount(h.db, null, "@operator"),
      () => account.setOperatorAccount(h.db, ben, "@operator"),
      () => void users.updateUser(h.db, ana, { instanceRole: "member" }),
    ]) {
      users.updateUser(h.db, ana, { instanceRole: "owner" });
      turnOnOwn(ana);
      account.setOperatorAccount(h.db, ana, "@operator");
      reconcile();
      expect(ownOn(ana)).toBe(false);
      undo();
      reconcile();
      expect(ownOn(ana)).toBe(true);
    }
  });

  it("leaves a calendar its owner turned off themselves off", () => {
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    account.setOperatorAccount(h.db, null, "@operator");
    reconcile();
    expect(ownOn(ana)).toBe(false);
  });

  it("is the same when run again", () => {
    turnOnOwn(ana);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    reconcile();
    expect(ownOn(ana)).toBe(false);
    account.setOperatorAccount(h.db, null, "@operator");
    reconcile();
    reconcile();
    expect(ownOn(ana)).toBe(true);
  });

  it("follows an account that is changed, with no one calling it", async () => {
    turnOnOwn(ana);
    users.updateUser(h.db, ben, { instanceRole: "member" });
    await settle();
    expect(account.operatorAccountOf(h.db)).toBe(ana);
    expect(ownOn(ana)).toBe(false);
  });

  it("tells the readers of both calendars", () => {
    const told: string[] = [];
    const stop = account.onOperatorAccountApplied((calendars) => told.push(...calendars));
    turnOnOwn(ana);
    account.setOperatorAccount(h.db, ana, "@operator");
    reconcile();
    stop();
    expect(told.sort()).toEqual(["@operator", slot(ana)].sort());
  });
});

describe("a Todo of the chosen account", () => {
  it("is on @operator's calendar, and one of another owner is not", async () => {
    const mine = await createTodo({ title: "Mine" });
    const theirs = await createTodo({ title: "Theirs" });
    await personOf(mine, ana);
    await personOf(theirs, ben);
    const calendarOf = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).owner as string;
    expect([await calendarOf(mine), await calendarOf(theirs)]).toEqual([slot(ana), slot(ben)]);
    account.setOperatorAccount(h.db, ana, "@operator");
    expect([await calendarOf(mine), await calendarOf(theirs)]).toEqual(["@operator", slot(ben)]);
    account.setOperatorAccount(h.db, null, "@operator");
    expect(await calendarOf(mine)).toBe(slot(ana));
  });
});
