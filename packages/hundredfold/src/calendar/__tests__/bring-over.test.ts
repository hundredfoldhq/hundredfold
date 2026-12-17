import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, expectStatus, MONDAY, at } from "./placement-harness.js";
import { employee, emptyRig, OPERATOR, slot, startRig, stopRig, when, type Rig } from "./bring-over-harness.js";
import { block, busy, calendarText, connect, dump, files, override, putFile, schedule, series, SECRET, turnOnOwn, WORDS } from "./bring-over-fixtures.js";

/**
 * Bring over (call C80, T103): one case for each row of the table in specs/013-todo-calendar/personal-department.md,
 * section 2, with a clash where one is possible, and what each moves, to whom it reads, and what is left.
 */

// From source the template is not where `TEMPLATE_DIR` looks for it, which is for the built tree.
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

let rig: Rig;
let ana: string;
const WEEK = `from=${MONDAY}&to=2027-01-17`;

beforeAll(async () => {
  rig = await startRig();
  ana = slot(rig.ana);
}, 60_000);
afterAll(stopRig);
beforeEach(() => {
  emptyRig(rig);
  turnOnOwn(rig);
});

const preview = async () => expectStatus(rig.press({ preview: true }), 200);
const bring = async () => expectStatus(rig.press({ fingerprint: (await preview()).fingerprint }), 200);
const rowsOf = <T>(sql: string, ...args: unknown[]): T[] => rig.db.prepare(sql).all(...args) as T[];
const count = (table: string, owner: string): number => rig.db.prepare(`SELECT COUNT(*) FROM ${table} WHERE owner = ?`).pluck().get(owner) as number;
const words = (entity: string, id: string) => rowsOf<{ field: string; words: string; boards: string; owner: string }>(
  "SELECT field, words, boards, owner FROM calendar_private_words WHERE side = 'live' AND entity = ? AND entity_id = ? ORDER BY field", entity, id);

describe("the table of rules", () => {
  it("has a rule for every calendar_ table in the schema, and none for a table that is not there", () => {
    return import("../bring-over.js").then(({ TABLE_RULES }) => {
      const tables = rowsOf<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'calendar\\_%' ESCAPE '\\'").map((row) => row.name);
      expect(tables.filter((name) => !(name in TABLE_RULES)), "a calendar table with no rule").toEqual([]);
      const named = Object.keys(TABLE_RULES).filter((name) => name.startsWith("calendar_"));
      expect(named.filter((name) => !tables.includes(name)), "a rule for a table that is not there").toEqual([]);
    });
  });
});

describe("busy time and its kinds (calendar_busy_blocks, calendar_busy_kinds)", () => {
  it("moves with its id and its kind, and its title and note become private words under the personal board", async () => {
    const noted = busy(rig, ana, { kind: "block", note: WORDS.note });
    const plain = busy(rig, ana, { title: null });
    const done = await bring();
    expect(done.moves).toMatchObject({ calendar_busy_blocks: 2, calendar_busy_kinds: 1, calendar_private_words: 2 });
    expect(rowsOf("SELECT id, owner, title, reason FROM calendar_busy_blocks ORDER BY id")).toEqual(
      [{ id: noted, owner: OPERATOR, title: null, reason: null }, { id: plain, owner: OPERATOR, title: null, reason: null }].sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(rig.db.prepare("SELECT kind FROM calendar_busy_kinds WHERE busy_id = ?").pluck().get(noted)).toBe("block");
    expect(words("busy", noted).map((row) => [row.field, row.words, JSON.parse(row.boards), row.owner])).toEqual([
      ["note", WORDS.note, [rig.board], OPERATOR], ["title", WORDS.title, [rig.board], OPERATOR],
    ]);
  });

  it("keeps the boards words already private had, and adds the personal board's", async () => {
    const id = busy(rig, ana, { title: null });
    rig.db.prepare("INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, words, boards, created_at) VALUES ('pw_old', ?, 'busy', ?, 'title', 'live', ?, '[\"somewhere\"]', ?)")
      .run(ana, id, WORDS.title, at(MONDAY, "08:00"));
    await bring();
    expect(words("busy", id).map((row) => [row.owner, JSON.parse(row.boards)])).toEqual([[OPERATOR, ["somewhere", rig.board]]]);
  });

  it("cuts a whole day again to the same dates where the zones differ, and keeps a repeat's clock time", async () => {
    // Tokyo is nine hours ahead of London: its Tuesday 5 January began on Monday at 15:00 London time.
    turnOnOwn(rig, "Asia/Tokyo");
    const day = busy(rig, ana, { allDay: true, start: "2027-01-04T15:00:00.000Z", end: "2027-01-05T15:00:00.000Z" });
    const weekly = busy(rig, ana, { start: "2027-01-04T01:00:00.000Z", end: "2027-01-04T02:00:00.000Z", repeat: { freq: "weekly", interval: 1, days: ["mon"] } });
    const single = busy(rig, ana, { start: "2027-01-04T04:00:00.000Z", end: "2027-01-04T05:00:00.000Z" });
    const seen = await preview();
    expect(seen.zones).toEqual({ from: "Asia/Tokyo", to: "Europe/London", differ: true });
    expect(seen.keepsClockTime.repeats).toBe(1);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const at_ = (id: string) => rowsOf<{ start: string; end: string }>('SELECT "start" AS start, "end" AS end FROM calendar_busy_blocks WHERE id = ?', id)[0];
    // Tuesday 5 January, in London now.
    expect(at_(day)).toEqual({ start: "2027-01-05T00:00:00.000Z", end: "2027-01-06T00:00:00.000Z" });
    // 10:00 to 11:00 on a Monday in Tokyo stays 10:00 to 11:00 in London.
    expect(at_(weekly)).toEqual({ start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z" });
    // One moment is one moment.
    expect(at_(single)).toEqual({ start: "2027-01-04T04:00:00.000Z", end: "2027-01-04T05:00:00.000Z" });
  });
});

describe("changed days (calendar_day_overrides)", () => {
  it("moves by date, its reason a private word, and leaves one that clashes with the Operator's, saying so", async () => {
    override(rig, ana, "2027-01-05");
    override(rig, ana, "2027-01-06", null);
    override(rig, OPERATOR, "2027-01-06", "kept");
    const seen = await preview();
    expect(seen.left.map((item: { what: string }) => item.what)).toContain("The changed day 2027-01-06");
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rowsOf("SELECT owner, date, reason FROM calendar_day_overrides ORDER BY owner, date")).toEqual([
      { owner: OPERATOR, date: "2027-01-05", reason: null }, { owner: OPERATOR, date: "2027-01-06", reason: "kept" }, { owner: ana, date: "2027-01-06", reason: null },
    ]);
    expect(words("override", `${OPERATOR}/2027-01-05`).map((row) => [row.words, JSON.parse(row.boards)])).toEqual([[WORDS.reason, [rig.board]]]);
    expect(words("override", `${ana}/2027-01-05`)).toEqual([]);
  });
});

describe("schedules (calendar_schedules, todo_schedule)", () => {
  const MORNINGS = { mon: [["06:00", "09:00"]] };

  it("moves with its id; an equal one of the same name is not, and what names it is pointed at that one; another's hours are named (2)", async () => {
    turnOnOwn(rig);
    const [work] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Work hours'", ana);
    const [theirs] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Work hours'", OPERATOR);
    const added = schedule(rig, ana, "Mornings", MORNINGS);
    const [clash] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'", ana).map((row) => row.id);
    rig.db.prepare("UPDATE calendar_schedules SET weekly = ? WHERE id = ?").run(JSON.stringify({ tue: [["10:00", "11:00"]] }), clash);
    rig.db.prepare("INSERT INTO todo_schedule (todo_id, schedule_id, updated_at) VALUES ('TST-1', ?, ?)").run(work!.id, when("08:00"));
    const seen = await preview();
    expect([...seen.named.schedules].sort()).toEqual(["Any time (2)", "Mornings"]);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rowsOf("SELECT id, owner, name FROM calendar_schedules WHERE id IN (?, ?) ORDER BY name", added, clash)).toEqual([
      { id: clash, owner: OPERATOR, name: "Any time (2)" }, { id: added, owner: OPERATOR, name: "Mornings" },
    ]);
    expect(rig.db.prepare("SELECT schedule_id FROM todo_schedule WHERE todo_id = 'TST-1'").pluck().get()).toBe(theirs!.id);
    expect(count("calendar_schedules", ana)).toBe(0);
  });

  it.each([["the same zone", undefined], ["another zone", "Asia/Tokyo"]])(
    "does not move hours nobody typed, in %s: what names them is pointed at the Operator's, and the preview does not list them", async (_label, zone) => {
      turnOnOwn(rig, zone);
      const [ours] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'", ana);
      const [theirs] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'", OPERATOR);
      rig.db.prepare("INSERT OR REPLACE INTO todo_schedule (todo_id, schedule_id, updated_at) VALUES ('TST-1', ?, ?)").run(ours!.id, when("08:00"));
      schedule(rig, ana, "Mornings", MORNINGS);
      const seen = await preview();
      expect(seen.named.schedules).toEqual(["Mornings"]);
      expect(seen.keepsClockTime.workHours).toEqual(zone ? ["Mornings"] : []);
      await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
      expect(rowsOf("SELECT name FROM calendar_schedules WHERE owner = ? ORDER BY name", OPERATOR)).toEqual([{ name: "Any time" }, { name: "Mornings" }, { name: "Work hours" }]);
      expect(rig.db.prepare("SELECT schedule_id FROM todo_schedule WHERE todo_id = 'TST-1'").pluck().get()).toBe(theirs!.id);
      expect(count("calendar_schedules", ana)).toBe(0);
    });

  it("moves no schedule, and only closes the calendar, when the only ones are the seeded ones", async () => {
    turnOnOwn(rig, "Asia/Tokyo");
    expect(rowsOf("SELECT id FROM calendar_schedules WHERE owner = ?", ana)).toHaveLength(2);
    const seen = await preview();
    expect([seen.closesOnly, seen.named.schedules]).toEqual([true, []]);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect([count("calendar_schedules", ana), count("calendar_schedules", OPERATOR)]).toEqual([0, 2]);
    await expectStatus(rig.press({ preview: true }), 409);
  });

  it("points the default at the Operator's same-named hours when the other calendar's default was a seeded one, and the Operator's was never on", async () => {
    turnOnOwn(rig);
    const [any] = rowsOf<{ id: string }>("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'", ana);
    rig.db.prepare("UPDATE calendar_owners SET default_schedule_id = ? WHERE owner = ?").run(any!.id, ana);
    schedule(rig, ana, "Mornings", MORNINGS);
    rig.db.prepare("DELETE FROM calendar_schedules WHERE owner = ?").run(OPERATOR);
    rig.db.prepare("DELETE FROM calendar_owners WHERE owner = ?").run(OPERATOR);
    const seen = await preview();
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const name = rig.db.prepare("SELECT s.name FROM calendar_owners o JOIN calendar_schedules s ON s.id = o.default_schedule_id WHERE o.owner = ?").pluck().get(OPERATOR);
    expect(name).toBe("Any time");
    expect(rowsOf("SELECT name FROM calendar_schedules WHERE owner = ? ORDER BY name", OPERATOR)).toEqual([{ name: "Any time" }, { name: "Mornings" }, { name: "Work hours" }]);
  });

  it("is told, where the zones differ, which hours keep their clock time", async () => {
    turnOnOwn(rig, "Asia/Tokyo");
    schedule(rig, ana, "Mornings", MORNINGS);
    schedule(rig, ana, "Tokyo evenings", MORNINGS, { zone: "Asia/Tokyo" });
    const seen = await preview();
    // Hours with a zone of their own keep their moment; the rest, the calendar's own two included, read in the new zone.
    expect(seen.keepsClockTime.workHours).toContain("Mornings");
    expect(seen.keepsClockTime.workHours).not.toContain("Tokyo evenings");
  });

  it("takes the other's zone and default hours, and is turned on, when the Operator's calendar never was", async () => {
    turnOnOwn(rig, "Asia/Tokyo");
    const id = schedule(rig, ana, "Mornings", MORNINGS);
    rig.db.prepare("UPDATE calendar_owners SET default_schedule_id = ? WHERE owner = ?").run(id, ana);
    rig.db.prepare("DELETE FROM calendar_schedules WHERE owner = ?").run(OPERATOR);
    rig.db.prepare("DELETE FROM calendar_owners WHERE owner = ?").run(OPERATOR);
    const seen = await preview();
    expect(seen.turnsOnOperator).toBe(true);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rowsOf("SELECT enabled, time_zone, default_schedule_id FROM calendar_owners WHERE owner = ?", OPERATOR)).toEqual([{ enabled: 1, time_zone: "Asia/Tokyo", default_schedule_id: id }]);
  });
});

describe("work blocks (calendar_work_blocks)", () => {
  it("moves those set by hand and those with work done, with the calendar's own reason, and leaves the placer's", async () => {
    const byHand = block(rig, ana, { source: "person" });
    const pinned = block(rig, ana, { source: "run", pinned: true, runId: "run_1" });
    const worked = block(rig, ana, { source: "placer", pinned: false, doneMin: 20 });
    const placed = block(rig, ana, { source: "placer", pinned: false });
    const fixed = block(rig, ana, { source: "fixed", pinned: true });
    await bring();
    const row = (id: string) => rowsOf<{ owner: string; reason: string; run_id: string | null; google_event_id: string | null }>("SELECT owner, reason, run_id, google_event_id FROM calendar_work_blocks WHERE id = ?", id)[0];
    for (const id of [byHand, pinned, worked]) expect(row(id), id).toEqual({ owner: OPERATOR, reason: "Brought over from the other calendar", run_id: null, google_event_id: null });
    for (const id of [placed, fixed]) expect(row(id)!.owner, id).toBe(ana);
    expect(JSON.stringify(rowsOf("SELECT * FROM calendar_work_blocks WHERE owner = ?", OPERATOR))).not.toContain("zebrafish");
  });

  it("keeps two pins that now overlap, both", async () => {
    block(rig, OPERATOR, { source: "person" });
    block(rig, ana, { source: "person" });
    await bring();
    expect(count("calendar_work_blocks", OPERATOR)).toBe(2);
  });
});

describe("repeating Todos (calendar_series, calendar_occurrences) and what the placer wrote down (calendar_deadline_states, calendar_causes)", () => {
  it("changes the series' owner and keeps its id and its occurrences, so no Todo is made twice", async () => {
    const id = series(rig, ana);
    rig.db.prepare("INSERT INTO calendar_causes (scope, owner, cause, noted_at) VALUES ('repair', ?, '{\"kind\":\"person\"}', ?), ('run:r1', ?, '{\"kind\":\"person\"}', ?)").run(ana, when("08:00"), ana, when("08:00"));
    rig.db.prepare("INSERT INTO calendar_deadline_states (todo_id, owner, state, shortfall_min, since) VALUES ('TST-2', ?, 'at_risk', 10, ?)").run(ana, when("08:00"));
    const seen = await preview();
    expect(seen.deleted).toEqual({ calendar_deadline_states: 1, calendar_causes: 1 });
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rowsOf("SELECT id, owner FROM calendar_series")).toEqual([{ id, owner: OPERATOR }]);
    expect(rowsOf("SELECT series_id, todo_id FROM calendar_occurrences")).toEqual([{ series_id: id, todo_id: "TST-9" }]);
    expect(rowsOf("SELECT scope, owner FROM calendar_causes WHERE owner = ? OR scope <> 'repair' ORDER BY scope", ana)).toEqual([{ scope: "run:r1", owner: ana }, { scope: `series:${id}`, owner: OPERATOR }]);
    expect(count("calendar_deadline_states", ana)).toBe(0);
  });
});

describe("a Google connection (calendar_connections, calendar_external_events, calendar_google_events, the token file)", () => {
  const tokenFiles = () => files(rig).filter((file) => file.includes("/secrets/calendar/"));

  it("moves together with its token file when the Operator has none connected", async () => {
    connect(rig, ana);
    const before = tokenFiles();
    expect(before).toHaveLength(1);
    const seen = await preview();
    expect(seen.moves).toMatchObject({ calendar_connections: 1, calendar_external_events: 1, calendar_google_events: 1 });
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
      expect([count(table, OPERATOR), count(table, ana)], table).toEqual([1, 0]);
    }
    const { readTokens } = await import("../google/token-files.js");
    expect(readTokens(rig.home, OPERATOR)).toEqual(SECRET);
    expect(readTokens(rig.home, ana)).toBeUndefined();
    expect(tokenFiles()).toHaveLength(1);
    expect(tokenFiles()).not.toEqual(before);
  });

  it("keeps the Operator's, and disconnects the other in the usual way, when both are connected", async () => {
    connect(rig, ana, "mine@example.test");
    connect(rig, OPERATOR, "theirs@example.test");
    const seen = await preview();
    expect(seen.left.map((item: { what: string }) => item.what)).toContain("The Google account mine@example.test");
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rowsOf("SELECT owner, account FROM calendar_connections")).toEqual([{ owner: OPERATOR, account: "theirs@example.test" }]);
    expect(count("calendar_external_events", ana) + count("calendar_google_events", ana)).toBe(0);
    expect(tokenFiles()).toHaveLength(1);
    const { readTokens } = await import("../google/token-files.js");
    expect(readTokens(rig.home, ana)).toBeUndefined();
  });

  it("is titles still shown only to its owner and those on their personal board", async () => {
    connect(rig, ana);
    await bring();
    const read = (who?: Record<string, string>) => call("GET", `/api/calendar?owner=${encodeURIComponent(OPERATOR)}&${WEEK}`, undefined, who);
    const mine = await read(rig.browser(rig.ana));
    const theirs = await read(await employee());
    expect(JSON.stringify(mine.body.external)).toContain("Call");
    expect(JSON.stringify(theirs.body.external)).not.toContain("Call");
  });
});

describe("private words (calendar_private_words) and what employees read", () => {
  it("reads \"Busy\" to an employee, over the tool, the API and the change list, and the words to the operator", async () => {
    const id = busy(rig, ana);
    const noted = busy(rig, ana, { kind: "block", note: WORDS.note });
    override(rig, ana, "2027-01-05");
    await bring();
    const { busyTitle } = await import("../../mcp/calendar-text.js");
    const tool = await employee();
    const api = await expectStatus(call("GET", `/api/calendar?owner=${encodeURIComponent(OPERATOR)}&${WEEK}`, undefined, tool), 200);
    const changes = await expectStatus(call("GET", `/api/calendar/changes?owner=${encodeURIComponent(OPERATOR)}&limit=200`, undefined, tool), 200);
    expect(busyTitle(api.busy.find((row: { id: string }) => row.id === id))).toBe("Busy");
    for (const reply of [api, changes]) expect(JSON.stringify(reply), "a moved word reached an employee").not.toContain("zebrafish");
    const mine = await expectStatus(call("GET", `/api/calendar?owner=${encodeURIComponent(OPERATOR)}&${WEEK}`, undefined, rig.browser(rig.ana)), 200);
    expect(mine.busy.find((row: { id: string }) => row.id === id)).toMatchObject({ title: WORDS.title });
    expect(mine.busy.find((row: { id: string }) => row.id === noted)).toMatchObject({ title: WORDS.title, note: WORDS.note });
    expect(mine.overrides[0].reason).toBe(WORDS.reason);
  });

  it("is held back from another owner account too, since the personal board is the operator's", async () => {
    busy(rig, ana);
    await bring();
    const other = await expectStatus(call("GET", `/api/calendar?owner=${encodeURIComponent(OPERATOR)}&${WEEK}`, undefined, rig.browser(rig.ben)), 200).catch((error: Error) => error.message);
    expect(JSON.stringify(other)).not.toContain("zebrafish");
  });
});

describe("scheduler runs (calendar_runs) and the change log (calendar_changes)", () => {
  it("never moves a run: the table is byte for byte what it was", async () => {
    busy(rig, ana);
    rig.db.prepare(
      `INSERT INTO calendar_runs (id, owner, "trigger", status, fingerprint, started_at, summary) VALUES ('run_a', ?, 'manual', 'applied', 'f', ?, ?)`,
    ).run(ana, when("07:00"), WORDS.reason);
    const before = dump(rig, ["calendar_runs"]);
    await bring();
    expect(dump(rig, ["calendar_runs"])).toEqual(before);
  });

  it("writes one config change on the Operator's calendar, with ids and no words", async () => {
    const id = busy(rig, ana);
    override(rig, ana, "2027-01-05");
    await bring();
    const changes = rowsOf<{ owner: string; entity: string; entity_id: string; after: string }>("SELECT owner, entity, entity_id, after FROM calendar_changes WHERE entity = 'config'");
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ owner: OPERATOR, entity_id: "bring-over" });
    expect(JSON.parse(changes[0]!.after)).toMatchObject({ from: ana, busy: [id], overrides: ["2027-01-05"] });
    expect(changes[0]!.after).not.toContain("zebrafish");
  });
});

describe("the calendar file (calendar/user-<id>.md and the last good settings)", () => {
  it("replaces the Operator's, still as shipped, and the last good settings match it", async () => {
    putFile(rig, ana, calendarText("\nhourly: true\n"));
    const seen = await preview();
    expect(seen.named.file).toMatchObject({ replaces: true });
    expect(seen.named.file.text).toContain(WORDS.file);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const text = fs.readFileSync(`${rig.home}/calendar/operator.md`, "utf-8");
    expect(text).toContain(WORDS.file);
    const { ownerSettings, parseRunConfig } = await import("../runs/config.js");
    const remembered = JSON.parse(fs.readFileSync(`${rig.home}/state/calendar/settings-operator.json`, "utf-8"));
    expect(remembered).toEqual(parseRunConfig(text).set);
    expect(ownerSettings(OPERATOR, rig.home).runs).toEqual({ enabled: true, hourly: false });
    // The old one is kept, whole, and no longer reads as the calendar's own.
    expect(fs.existsSync(`${rig.home}/calendar/user-${rig.ana}.md`)).toBe(false);
    expect(fs.readFileSync(`${rig.home}/calendar/brought-over/user-${rig.ana}.md`, "utf-8")).toBe(text);
    expect(fs.existsSync(`${rig.home}/state/calendar/settings-user-${rig.ana}.json`)).toBe(false);
  });

  it("leaves the Operator's, once edited, and shows the other beside it", async () => {
    putFile(rig, OPERATOR, "My own rules.\n");
    putFile(rig, ana);
    busy(rig, ana);
    const seen = await preview();
    expect(seen.named.file).toMatchObject({ replaces: false });
    expect(seen.left.map((item: { what: string }) => item.what)).toContain("The calendar file");
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(fs.readFileSync(`${rig.home}/calendar/operator.md`, "utf-8")).toBe("My own rules.\n");
    expect(fs.existsSync(`${rig.home}/calendar/user-${rig.ana}.md`)).toBe(true);
  });
});

describe("afterwards", () => {
  it("turns the old calendar off, empty, and turning it back on once the choice ends brings it back with nothing on it", async () => {
    busy(rig, ana);
    putFile(rig, ana);
    await bring();
    const account = await import("../operator-account.js");
    expect(rowsOf("SELECT enabled, time_zone, default_schedule_id FROM calendar_owners WHERE owner = ?", ana)).toEqual([{ enabled: 0, time_zone: null, default_schedule_id: null }]);
    expect(rig.db.prepare("SELECT own_off_user_id FROM calendar_operator_account").pluck().get()).toBe(rig.ana);
    expect(account.typedOnCalendar(rig.db, ana, rig.h.context.getConfig(), rig.home)).toEqual([]);
    account.setOperatorAccount(rig.db, null, OPERATOR);
    account.reconcile(rig.db, { repair: () => {}, request: () => {} }, rig.h.context.getConfig(), rig.home);
    expect(rowsOf("SELECT enabled FROM calendar_owners WHERE owner = ?", ana)).toEqual([{ enabled: 1 }]);
    expect(account.typedOnCalendar(rig.db, ana, rig.h.context.getConfig(), rig.home)).toEqual([]);
    account.setOperatorAccount(rig.db, rig.ana, OPERATOR, new Date().toISOString(), { confirm: true });
  });

  it("answers nothing_to_bring to a second press, and the preview made from the plan is what was done", async () => {
    busy(rig, ana);
    override(rig, ana, "2027-01-05");
    const seen = await preview();
    const done = await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(done).toMatchObject({ moved: true, fingerprint: seen.fingerprint, moves: seen.moves });
    const second = await rig.press({ preview: true });
    expect([second.status, second.body.code]).toEqual([409, "nothing_to_bring"]);
    const third = await rig.press({ fingerprint: seen.fingerprint });
    expect([third.status, third.body.code]).toEqual([409, "nothing_to_bring"]);
  });
});
