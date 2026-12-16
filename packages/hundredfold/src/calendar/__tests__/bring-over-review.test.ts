import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, expectStatus } from "./placement-harness.js";
import { emptyRig, OPERATOR, slot, startRig, stopRig, when, type Rig } from "./bring-over-harness.js";
import { block, busy, calendarText, connect, files, override, putFile, schedule, SECRET, turnOnOwn } from "./bring-over-fixtures.js";

/**
 * Bring over (call C80, T103), from a review: names that must not clash, a repeat in the hour the clocks skip, a calendar
 * that holds only what stays behind, the grant of a Google account, a file that could not be put aside, and a test for
 * each step that nothing else would notice missing.
 */

vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

let rig: Rig;
let ana: string;

beforeAll(async () => {
  rig = await startRig();
  ana = slot(rig.ana);
}, 60_000);
afterAll(stopRig);
beforeEach(() => {
  emptyRig(rig);
  turnOnOwn(rig);
});
afterEach(() => vi.restoreAllMocks());

const preview = async () => expectStatus(rig.press({ preview: true }), 200);
const bring = async () => expectStatus(rig.press({ fingerprint: (await preview()).fingerprint }), 200);
const rowsOf = <T>(sql: string, ...args: unknown[]): T[] => rig.db.prepare(sql).all(...args) as T[];
const HOURS = (n: number) => ({ mon: [[`0${n}:00`, `0${n + 1}:00`]] });
const stateOf = async () => (await call("GET", "/api/calendar/operator-account", undefined, rig.browser(rig.ana))).body;

describe("names of working hours", () => {
  it("are never given twice, whatever the order and whatever the other calendar already has", async () => {
    schedule(rig, OPERATOR, "Deep work", HOURS(1));
    schedule(rig, ana, "Deep work", HOURS(2));
    schedule(rig, ana, "Deep work (2)", HOURS(3));
    const seen = await preview();
    expect(new Set(seen.named.schedules).size).toBe(seen.named.schedules.length);
    expect([...seen.named.schedules].sort()).toEqual(["Deep work (2)", "Deep work (3)"]);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const names = rowsOf<{ name: string }>("SELECT name FROM calendar_schedules WHERE owner = ? ORDER BY name", OPERATOR).map((row) => row.name);
    expect(names).toEqual(["Any time", "Deep work", "Deep work (2)", "Deep work (3)", "Work hours"]);
  });
});

describe("a repeat that begins where the clocks skip an hour", () => {
  it("keeps its clock time and its length, and the move does not fail", async () => {
    turnOnOwn(rig, "Asia/Tokyo");
    // 01:15 to 01:45 in Tokyo, repeating weekly from the Sunday the clocks go forward in London (2027-03-28).
    const id = busy(rig, ana, { start: "2027-03-27T16:15:00.000Z", end: "2027-03-27T16:45:00.000Z", repeat: { freq: "weekly", interval: 1, days: ["sun"] } });
    const seen = await preview();
    expect(seen.keepsClockTime.repeats).toBe(1);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const [row] = rowsOf<{ start: string; end: string; owner: string }>('SELECT "start", "end", owner FROM calendar_busy_blocks WHERE id = ?', id);
    expect(row!.owner).toBe(OPERATOR);
    expect(Date.parse(row!.end) - Date.parse(row!.start)).toBe(30 * 60_000);
    // The clock time it asks for is not there that day: it is the nearest one that is, and the length is kept.
    expect(Date.parse(row!.start)).toBeGreaterThanOrEqual(Date.parse("2027-03-28T01:00:00.000Z"));
    expect(Date.parse(row!.start)).toBeLessThanOrEqual(Date.parse("2027-03-28T02:00:00.000Z"));
  });
});

describe("a calendar that holds only what stays behind is still closed", () => {
  const closes = async () => {
    const seen = await preview();
    expect(seen.closesOnly).toBe(true);
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(rig.db.prepare("SELECT enabled FROM calendar_owners WHERE owner = ?").pluck().get(ana)).toBe(0);
    expect(rig.db.prepare("SELECT own_off_user_id FROM calendar_operator_account").pluck().get()).toBe(rig.ana);
    const again = await rig.press({ preview: true });
    expect([again.status, again.body.code]).toEqual([409, "nothing_to_bring"]);
  };

  it.each([["the same as the Operator's", true], ["another than the Operator's", false]])("when it holds only a time zone, %s", async (_label, same) => {
    turnOnOwn(rig, "Asia/Tokyo");
    if (same) rig.db.prepare("UPDATE calendar_owners SET time_zone = 'Asia/Tokyo' WHERE owner = ?").run(OPERATOR);
    expect((await stateOf()).keptFor).toEqual(["a time zone you set"]);
    await closes();
  });

  it("when it holds only a changed day that the Operator's has too", async () => {
    override(rig, ana, "2027-01-06");
    override(rig, OPERATOR, "2027-01-06", "theirs");
    await closes();
    expect(rowsOf("SELECT owner FROM calendar_day_overrides ORDER BY owner")).toEqual([{ owner: OPERATOR }, { owner: ana }]);
  });

  it("when it holds only a calendar file that the Operator's has a changed one to meet", async () => {
    putFile(rig, ana);
    putFile(rig, OPERATOR, calendarText("the operator's own line"));
    const seen = await preview();
    expect(seen.named.file).toMatchObject({ replaces: false });
    await closes();
    expect(fs.readFileSync(`${rig.home}/calendar/operator.md`, "utf-8")).toContain("the operator's own line");
  });
});

describe("the reasons of blocks that are replaced", () => {
  it("are counted in the answer, and a calendar's own sentence is not one", async () => {
    block(rig, ana, { source: "person", reason: "Reason typed by hand" });
    block(rig, ana, { source: "person", pinned: true, reason: "Placed for work" });
    block(rig, ana, { source: "person", reason: "Brought over from the other calendar" });
    const seen = await preview();
    expect(seen.replacedReasons).toBe(2);
    expect(JSON.stringify(seen)).not.toContain("Reason typed by hand");
  });
});

describe("the Google grant of the calendar that is closed", () => {
  async function bringWith(operatorAccount: string, hooks: { revoke: (owner: string, held: unknown) => Promise<void> }) {
    connect(rig, ana, "mine@example.test");
    connect(rig, OPERATOR, operatorAccount);
    const { bringOver, previewBringOver } = await import("../bring-over.js");
    const ctx = { db: rig.db, home: rig.home, config: rig.h.context.getConfig() };
    const outcome = bringOver(ctx, ana, previewBringOver(ctx, ana).fingerprint, { actor: ana, source: "web" }, hooks);
    expect(outcome.kind).toBe("moved");
    if (outcome.kind === "moved") await outcome.finish();
  }

  it("is not withdrawn while the Operator's calendar uses the same account", async () => {
    const revoke = vi.fn(async () => undefined);
    await bringWith("mine@example.test", { revoke });
    expect(revoke).not.toHaveBeenCalled();
    expect(rowsOf("SELECT owner, account FROM calendar_connections")).toEqual([{ owner: OPERATOR, account: "mine@example.test" }]);
  });

  it("is withdrawn once, with the old tokens, when the Operator's calendar has another", async () => {
    const revoke = vi.fn(async () => undefined);
    await bringWith("theirs@example.test", { revoke });
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(ana, SECRET);
  });
});

describe("a calendar file that could not be put aside", () => {
  it("is told, and pressing again finishes it without carrying it twice", async () => {
    busy(rig, ana);
    putFile(rig, ana);
    // A file where the folder should be.
    fs.mkdirSync(`${rig.home}/calendar`, { recursive: true });
    fs.writeFileSync(`${rig.home}/calendar/brought-over`, "in the way");
    const first = await rig.press({ fingerprint: (await preview()).fingerprint });
    expect(first.status).toBe(200);
    expect(first.body.unfinished).toEqual(["calendar file"]);
    expect(fs.readFileSync(`${rig.home}/calendar/operator.md`, "utf-8")).toBe(calendarText());
    // Both calendars were placed again, whatever the file did.
    expect(rig.db.prepare("SELECT enabled FROM calendar_owners WHERE owner = ?").pluck().get(ana)).toBe(0);
    const seen = await preview();
    expect(seen.moves).toMatchObject({ calendar_busy_blocks: 0 });
    fs.rmSync(`${rig.home}/calendar/brought-over`);
    const second = await rig.press({ fingerprint: seen.fingerprint });
    expect([second.status, second.body.unfinished]).toEqual([200, undefined]);
    expect(files(rig).some((file) => file.includes("/brought-over/"))).toBe(true);
    expect(fs.existsSync(`${rig.home}/calendar/user-${rig.ana}.md`)).toBe(false);
    expect((await stateOf()).state).toBe("merged");
  });
});

describe("what nothing else notices missing", () => {
  it("places both calendars again, and gives a Operator's calendar that was never on its file", async () => {
    busy(rig, ana);
    rig.db.prepare("UPDATE calendar_owners SET enabled = 0 WHERE owner = ?").run(OPERATOR);
    fs.rmSync(`${rig.home}/calendar/operator.md`, { force: true });
    const request = vi.spyOn(rig.h.context.calendarRepair!, "request");
    await bring();
    expect([...new Set(request.mock.calls.map((args) => args[0]))].sort()).toEqual([ana, OPERATOR].sort());
    expect(fs.existsSync(`${rig.home}/calendar/operator.md`)).toBe(true);
  });

  it("keeps a token file private to its owner", async () => {
    connect(rig, ana);
    await bring();
    const { tokenFilePath } = await import("../google/token-files.js");
    expect(fs.statSync(tokenFilePath(rig.home, OPERATOR)).mode & 0o777).toBe(0o600);
  });

  it("refuses to undo a change, or a run, of the calendar that was brought over", async () => {
    const mine = rig.browser(rig.ana);
    const [early, gone] = [busy(rig, ana), busy(rig, ana)];
    busy(rig, ana);
    for (const id of [early, gone]) await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, undefined, mine), 200);
    const changeOf = (id: string) => rig.db.prepare("SELECT id FROM calendar_changes WHERE owner = ? AND entity = 'busy' AND entity_id = ?").pluck().get(ana, id) as string;
    rig.db.prepare(
      `INSERT INTO calendar_runs (id, owner, "trigger", status, fingerprint, started_at) VALUES ('run_old', ?, 'manual', 'applied', 'f', ?)`,
    ).run(ana, when("07:00"));
    // Before the move a deletion is taken back, and a run is not refused for having been moved away from.
    await expectStatus(call("POST", `/api/calendar/changes/${changeOf(early)}/undo`, {}, mine), 200);
    const before = await call("GET", "/api/calendar/runs/run_old/undo", undefined, mine);
    expect(before.body?.error ?? "").not.toContain("brought over");
    await bring();
    const undone = await call("POST", `/api/calendar/changes/${changeOf(gone)}/undo`, {}, mine);
    expect([undone.status, undone.body.code]).toEqual([409, "calendar_change_superseded"]);
    expect(rig.db.prepare("SELECT COUNT(*) FROM calendar_busy_blocks WHERE id = ?").pluck().get(gone)).toBe(0);
    const after = await call("GET", "/api/calendar/runs/run_old/undo", undefined, mine);
    expect([after.status, after.body.code]).toEqual([409, "calendar_run_not_undoable"]);
    expect(after.body.error).toContain("brought over");
  });
});

describe("hours nobody changed, when the Operator's of that name are gone", () => {
  it("point what named them at the Operator's default", async () => {
    const mineId = rig.db.prepare("SELECT id FROM calendar_schedules WHERE owner = ? AND name = 'Any time'").pluck().get(ana) as string;
    rig.db.prepare("INSERT OR REPLACE INTO todo_schedule (todo_id, schedule_id, updated_at) VALUES ('GEN-1', ?, ?)").run(mineId, when("08:00"));
    rig.db.prepare("DELETE FROM calendar_schedules WHERE owner = ? AND name = 'Any time'").run(OPERATOR);
    busy(rig, ana);
    await bring();
    const now = rig.db.prepare("SELECT schedule_id FROM todo_schedule WHERE todo_id = 'GEN-1'").pluck().get();
    const theirs = rig.db.prepare("SELECT default_schedule_id FROM calendar_owners WHERE owner = ?").pluck().get(OPERATOR);
    expect(now).toBe(theirs);
  });
});
