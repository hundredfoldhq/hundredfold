import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Visibility } from "../privacy/readable.js";

vi.mock("../privacy/calendar-replies.js", () => ({ hearRunSession: () => true }));
vi.mock("../privacy/detect.js", () => ({ privateBoardsCarried: () => [] }));

const { earlierReasons } = await import("../runs/earlier-words.js");
const { CALENDAR_RUN_TABLES } = await import("../runs/schema.js");
const { recordRunTodos, recordWordsGiven, runWordsReader } = await import("../runs/store.js");

/** What a run's words can name, over many runs: what is asked, how often, and what is kept (FR-078). */

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, total_cost REAL)");
  for (const { ddl } of CALENDAR_RUN_TABLES) db.exec(ddl);
});

const reader = (hidden: readonly string[] = [], active = true) => {
  const canReadTodo = vi.fn((id: string) => !hidden.includes(id));
  return { canReadTodo, visibility: { active, canReadTodo } as unknown as Visibility };
};

const to = { runId: "next", sessionId: "s" };
const WITHHELD = { reason: "", reasonWithheld: true };

/** Runs r0 to r(count-1), each shown a Todo of its own and given the words of the one before. */
function chain(count: number) {
  for (let index = 0; index < count; index++) {
    recordRunTodos(db, `r${index}`, [`t${index}`, "shared"]);
    if (index > 0) recordWordsGiven(db, `r${index - 1}`, `r${index}`);
  }
}

describe("an earlier run's words", () => {
  it("are judged by every run behind them, each Todo asked about once for a whole reply", () => {
    chain(20);
    const { visibility, canReadTodo } = reader();
    const reasonOf = earlierReasons(db, visibility, to);
    for (let round = 0; round < 3; round++) {
      for (let index = 0; index < 20; index++) expect(reasonOf({ runId: `r${index}`, reason: "x" })).toEqual({ reason: "x" });
    }
    expect(canReadTodo).toHaveBeenCalledTimes(21);
  });

  it("are withheld from the first run whose Todo is unreadable onwards, and not before it", () => {
    chain(6);
    const reasonOf = earlierReasons(db, reader(["t3"]).visibility, to);
    const given = [5, 0, 4, 2, 3, 1].filter((index) => reasonOf({ runId: `r${index}`, reason: "x" }).reason === "x");
    expect(given).toEqual([0, 2, 1]);
  });

  it("leave the run given them with its own Todos and a link, and nothing where they were withheld", () => {
    chain(3);
    recordRunTodos(db, "next", ["t9"]);
    const reasonOf = earlierReasons(db, reader(["t2"]).visibility, to);
    expect(reasonOf({ runId: "r2", reason: "x" })).toEqual(WITHHELD);
    expect(reasonOf({ runId: "r1", reason: "x" })).toEqual({ reason: "x" });
    const { shownTo, givenTo } = runWordsReader(db);
    expect(shownTo("next")).toEqual(["t9"]);
    expect(givenTo("next")).toEqual(["r1"]);
  });

  it("are not known, however far back a run with nothing recorded is", () => {
    chain(5);
    db.prepare("DELETE FROM calendar_run_todos WHERE run_id = 'r0'").run();
    expect(earlierReasons(db, reader().visibility, to)({ runId: "r4", reason: "x" })).toEqual(WITHHELD);
    expect(earlierReasons(db, reader([], false).visibility, to)({ runId: "r4", reason: "x" })).toEqual({ reason: "x" });
  });

  it("are judged where runs were given each other's", () => {
    chain(3);
    recordWordsGiven(db, "r2", "r0");
    expect(earlierReasons(db, reader().visibility, to)({ runId: "r1", reason: "x" })).toEqual({ reason: "x" });
    expect(earlierReasons(db, reader(["t2"]).visibility, to)({ runId: "r1", reason: "x" })).toEqual(WITHHELD);
  });
});
