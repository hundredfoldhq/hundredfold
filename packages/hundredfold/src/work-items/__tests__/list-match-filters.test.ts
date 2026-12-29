import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The `is.<field>` / `not.<field>` list filters and the `start` / `due` date filters, from the URL to the rows. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-list-match-"));

let store: typeof import("../store.js");
let precision: typeof import("../../calendar/precision.js");
let query: typeof import("../../gateway/work-item-query.js");
let labels: typeof import("../labels.js");
let sprints: typeof import("../sprints.js");
let people: typeof import("../todo-people.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  store = await import("../store.js");
  precision = await import("../../calendar/precision.js");
  query = await import("../../gateway/work-item-query.js");
  labels = await import("../labels.js");
  sprints = await import("../sprints.js");
  people = await import("../todo-people.js");
  db = (await import("../../shared/db.js")).initDb();
});

afterAll(() => vi.useRealTimers());

const read = (qs: string) => query.readWorkItemQueryParams(new URL(`http://x/api/work-items?${qs}`));
const refused = (qs: string): string => {
  const parsed = read(qs);
  expect(parsed.ok, qs).toBe(false);
  return parsed.ok ? "" : parsed.error;
};
/** The titles a list URL returns, over every status, sorted. */
function titles(qs: string, extra: Record<string, unknown> = {}): string[] {
  const parsed = read(qs);
  if (!parsed.ok) throw new Error(parsed.error);
  const page = store.queryWorkItems({ ...parsed.value.filter, ...extra, limit: 100, offset: 0 });
  return page.workItems.map((item) => item.title).sort();
}

describe("a range to the last day there is", () => {
  it("keeps a timed date, which has no later day to stop before", () => {
    const id = store.createWorkItem({ title: "timed due", sprint: "none", dueAt: "2026-06-01T10:00:00.000Z" } as never).id;
    expect(titles("due=2026-01-01..9999-12-31&zone=UTC")).toContain("timed due");
    expect(titles("due=..9999-12-31&zone=America/Los_Angeles")).toContain("timed due");
    db.prepare("DELETE FROM work_items WHERE id = ?").run(id);
  });
});

describe("match: every field", () => {
  const ids: Record<string, string> = {};
  beforeAll(() => {
    const open = sprints.createSprint({ name: "Alpha" });
    sprints.startSprint(open.id);
    sprints.createSprint({ name: "Beta" });
    const make = (title: string, input: Record<string, unknown> = {}) => {
      const item = store.createWorkItem({ title, sprint: "none", ...input } as never);
      ids[title] = item.id;
      return item;
    };
    make("a", { assignee: "dev-one", department: "ops", source: "human", priority: 0, sprint: "Alpha" });
    make("b", { assignee: "dev-two", department: "home", source: "cron", priority: 1, sprint: "Beta" });
    make("c", { assignee: "dev-one", department: "ops", source: "human", priority: 2 });
    make("d", { priority: 3, source: "connector" });
    make("e", { assignee: "dev-three", department: "home", source: "session", sprint: "Alpha" });
    const now = new Date().toISOString();
    people.writeTodoPerson(db, ids.a!, "user:ann", "operator", now);
    people.writeTodoPerson(db, ids.b!, "user:bob", "operator", now);
    people.writeTodoPerson(db, ids.c!, "user:ann", "operator", now);
    for (const name of ["bug", "ui", "docs"]) labels.createLabel({ name });
    labels.setWorkItemLabels(ids.a!, ["bug", "ui"], "operator");
    labels.setWorkItemLabels(ids.b!, ["bug"], "operator");
    labels.setWorkItemLabels(ids.c!, ["docs"], "operator");
  });
  const mine = (qs: string) => titles(qs).filter((title) => title in ids);

  const cases: Array<[string, string, string[]]> = [
    // field, a value, the rows the field's none choice finds
    ["assignee", "dev-one", ["d"]],
    ["humanAssignee", "user:ann", ["d", "e"]],
    ["department", "ops", ["d"]],
    ["source", "human", []],
    ["priority", "0", []],
    ["label", "bug", ["d", "e"]],
    ["sprint", "Alpha", ["c", "d"]],
  ];
  const second: Record<string, string> = { assignee: "dev-two", humanAssignee: "user:bob", department: "home", source: "cron", priority: "1", label: "docs", sprint: "Beta" };
  const none: Record<string, string> = { assignee: "@unassigned", humanAssignee: "@unassigned", department: "@none", sprint: "none", label: "@none" };

  it.each(cases)("%s: one value, several, none, is not", (field, one, noneRows) => {
    expect(mine(`is.${field}=${encodeURIComponent(one)}`)).toEqual(expectedOne(field));
    expect(mine(`is.${field}=${encodeURIComponent(one)}&is.${field}=${encodeURIComponent(second[field]!)}`)).toEqual(expectedTwo(field));
    if (none[field]) expect(mine(`is.${field}=${encodeURIComponent(none[field]!)}`)).toEqual(noneRows);
    // `not` keeps the rows where the field is empty.
    expect(mine(`not.${field}=${encodeURIComponent(one)}&not.${field}=${encodeURIComponent(second[field]!)}`)).toEqual(expectedNeither(field));
  });

  function expectedOne(field: string): string[] {
    return ({ assignee: ["a", "c"], humanAssignee: ["a", "c"], department: ["a", "c"], source: ["a", "c"], priority: ["a"], label: ["a", "b"], sprint: ["a", "e"] } as Record<string, string[]>)[field]!;
  }
  function expectedTwo(field: string): string[] {
    return ({ assignee: ["a", "b", "c"], humanAssignee: ["a", "b", "c"], department: ["a", "b", "c", "e"], source: ["a", "b", "c"], priority: ["a", "b"], label: ["a", "b", "c"], sprint: ["a", "b", "e"] } as Record<string, string[]>)[field]!;
  }
  function expectedNeither(field: string): string[] {
    return ({ assignee: ["d", "e"], humanAssignee: ["d", "e"], department: ["d"], source: ["d", "e"], priority: ["c", "d", "e"], label: ["d", "e"], sprint: ["c", "d"] } as Record<string, string[]>)[field]!;
  }

  it("is none of the values with no value at all: the filter is absent", () => {
    expect(mine("")).toHaveLength(5);
  });

  it("a Todo whose column is NULL survives `not` (assignee, department, label, person)", () => {
    expect(mine("not.assignee=dev-one")).toContain("d");
    expect(mine("not.department=ops")).toContain("d");
    expect(mine("not.label=bug")).toContain("d");
    expect(mine("not.humanAssignee=user:ann")).toContain("d");
    expect(mine("not.assignee=@unassigned")).toEqual(["a", "b", "c", "e"]);
    expect(mine("not.label=@none")).toEqual(["a", "b", "c"]);
  });

  it("matches a label by id or by display name", () => {
    const id = labels.listLabels().find((label) => label.name === "ui")!.id;
    expect(mine(`is.label=${id}`)).toEqual(["a"]);
    expect(mine("is.label=UI")).toEqual(["a"]);
  });

  it("mixes the none choice with named values", () => {
    expect(mine("is.assignee=@unassigned&is.assignee=dev-two")).toEqual(["b", "d"]);
    expect(mine("is.label=@none&is.label=docs")).toEqual(["c", "d", "e"]);
    expect(mine("is.sprint=none&is.sprint=active")).toEqual(["a", "c", "d", "e"]);
    expect(mine("is.sprint=beta&is.sprint=ALPHA&is.sprint=nope")).toEqual(["a", "b", "e"]);
    expect(mine("not.sprint=beta&not.sprint=none")).toEqual(["a", "e"]);
  });

  it("ANDs across fields and with the existing params", () => {
    expect(mine("is.department=ops&is.source=human&not.priority=0")).toEqual(["c"]);
    expect(mine("is.label=bug&is.label=docs&not.assignee=dev-one")).toEqual(["b"]);
    expect(mine("is.department=ops&is.department=home&not.department=ops")).toEqual(["b", "e"]);
    expect(mine("is.department=ops&assignee=dev-one&is.priority=2")).toEqual(["c"]);
    expect(mine("is.assignee=dev-one&not.assignee=dev-one")).toEqual([]);
  });

  it("totals and paging follow the filter", () => {
    const parsed = read("is.department=ops&is.department=home");
    if (!parsed.ok) throw new Error(parsed.error);
    const page = store.queryWorkItems({ ...parsed.value.filter, limit: 2, offset: 0 });
    expect(page.total).toBe(4);
    expect(page.totals.backlog).toBe(4);
    expect(page.workItems).toHaveLength(2);
    expect(page.nextOffset).toBe(2);
    const rest = store.queryWorkItems({ ...parsed.value.filter, limit: 2, offset: 2 });
    expect(rest.workItems).toHaveLength(2);
    expect(rest.nextOffset).toBeNull();
    expect(new Set([...page.workItems, ...rest.workItems].map((item) => item.id)).size).toBe(4);
  });

  it("parses to one match entry per param name, values deduplicated", () => {
    const parsed = read("is.label=Bug&is.label=bug&not.label=docs&is.priority=1&is.priority=2&is.sprint=ACTIVE");
    expect(parsed.ok && parsed.value.filter.match).toEqual([
      { field: "label", values: ["bug"], not: false },
      { field: "label", values: ["docs"], not: true },
      { field: "priority", values: ["1", "2"], not: false },
      { field: "sprint", values: ["active"], not: false },
    ]);
  });
});

describe("match: 400s name the param", () => {
  it.each([
    ["is.colour=red", "is.colour"],
    ["not.title=x", "not.title"],
    ["is.priority=4", "is.priority"],
    ["not.priority=high", "not.priority"],
    ["is.source=email", "is.source"],
    ["is.label=%21%21", "is.label"],
    ["is.sprint=all", "is.sprint"],
    ["is.assignee=", "is.assignee"],
    ["not.department=%20", "not.department"],
    [`is.assignee=${"x".repeat(201)}`, "is.assignee"],
    [`not.label=${Array.from({ length: 51 }, (_, i) => `l${i}`).join("&not.label=")}`, "not.label"],
  ])("%s", (qs, name) => {
    expect(refused(qs)).toContain(name);
  });

  it("allows exactly 50 values and 200 characters", () => {
    expect(read(`is.assignee=${Array.from({ length: 50 }, (_, i) => `a${i}`).join("&is.assignee=")}`).ok).toBe(true);
    expect(read(`is.assignee=${"x".repeat(200)}`).ok).toBe(true);
  });

  it("leaves the existing single-valued params as they were", () => {
    const parsed = read("department=ops&humanAssignee=user:ann&rootDepartment=ops&label=bug&sprint=Alpha");
    expect(parsed.ok && parsed.value.filter).toMatchObject({ department: "ops", humanAssignee: "user:ann", rootDepartment: "ops", label: "bug", sprint: "Alpha" });
    expect(parsed.ok && parsed.value.filter.match).toBeUndefined();
  });
});

describe("start and due", () => {
  /** A fixed "now": Thu 2026-12-17 12:00 UTC. */
  const NOW = Date.parse("2026-12-17T12:00:00.000Z");
  const dated: Record<string, string> = {};
  beforeAll(() => {
    const make = (title: string, field: "start" | "due", value: string | null, wholeDay = false) => {
      const item = store.createWorkItem({ title, ...(value ? { [field === "start" ? "startAt" : "dueAt"]: value } : {}) } as never);
      if (wholeDay && value) precision.writeDateOnly(db, item.id, field, true);
      dated[title] = item.id;
      return item;
    };
    for (const field of ["start", "due"] as const) {
      const f = field[0]!;
      make(`${f}-none`, field, null);
      make(`${f}-day-yesterday`, field, "2026-12-16T00:00:00.000Z", true);
      make(`${f}-day-today`, field, "2026-12-17T00:00:00.000Z", true);
      make(`${f}-day-tomorrow`, field, "2026-12-18T00:00:00.000Z", true);
      make(`${f}-day-in6`, field, "2026-12-23T00:00:00.000Z", true);
      make(`${f}-day-in7`, field, "2026-12-24T00:00:00.000Z", true);
      make(`${f}-day-in29`, field, "2027-01-15T00:00:00.000Z", true);
      make(`${f}-day-in30`, field, "2027-01-16T00:00:00.000Z", true);
      make(`${f}-time-past`, field, "2026-12-17T11:59:59.999Z");
      make(`${f}-time-now`, field, "2026-12-17T12:00:00.000Z");
      make(`${f}-time-ahead`, field, "2026-12-17T12:00:00.001Z");
      make(`${f}-time-late-today`, field, "2026-12-17T23:59:59.999Z");
      make(`${f}-time-tomorrow`, field, "2026-12-18T00:00:00.000Z");
      make(`${f}-time-last-week`, field, "2026-12-10T08:00:00.000Z");
    }
  });
  const withNow = (when: number, run: () => void) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(when);
    try { run(); } finally { vi.useRealTimers(); }
  };
  const on = (qs: string, prefix: string, now = NOW): string[] => {
    let out: string[] = [];
    withNow(now, () => { out = titles(qs).filter((title) => title.startsWith(`${prefix}-`)).map((title) => title.slice(prefix.length + 1)); });
    return out;
  };

  it("today, in UTC", () => {
    expect(on("start=today&zone=UTC", "s")).toEqual(["day-today", "time-ahead", "time-late-today", "time-now", "time-past"]);
    expect(on("due=today&zone=UTC", "d")).toEqual(["day-today", "time-ahead", "time-late-today", "time-now", "time-past"]);
  });

  it("week is today and the next 6 days, month today and the next 29", () => {
    expect(on("due=week&zone=UTC", "d")).toEqual(["day-in6", "day-today", "day-tomorrow", "time-ahead", "time-late-today", "time-now", "time-past", "time-tomorrow"]);
    expect(on("start=month&zone=UTC", "s")).toEqual(["day-in29", "day-in6", "day-in7", "day-today", "day-tomorrow", "time-ahead", "time-late-today", "time-now", "time-past", "time-tomorrow"]);
  });

  it("none is the Todos with no such date", () => {
    expect(on("start=none", "s")).toEqual(["none"]);
    expect(on("due=none", "d")).toEqual(["none"]);
  });

  it("ranges are inclusive, and either end may be open", () => {
    expect(on("due=2026-12-17..2026-12-18&zone=UTC", "d")).toEqual(["day-today", "day-tomorrow", "time-ahead", "time-late-today", "time-now", "time-past", "time-tomorrow"]);
    expect(on("due=2026-12-18..2026-12-18&zone=UTC", "d")).toEqual(["day-tomorrow", "time-tomorrow"]);
    expect(on("start=..2026-12-16&zone=UTC", "s")).toEqual(["day-yesterday", "time-last-week"]);
    expect(on("start=2027-01-15..&zone=UTC", "s")).toEqual(["day-in29", "day-in30"]);
  });

  it("later and overdue compare a time with now and a whole day with today", () => {
    expect(on("start=later&zone=UTC", "s")).toEqual(["day-in29", "day-in30", "day-in6", "day-in7", "day-tomorrow", "time-ahead", "time-late-today", "time-tomorrow"]);
    expect(on("due=overdue&zone=UTC", "d")).toEqual(["day-yesterday", "time-last-week", "time-past"]);
  });

  it("ready leaves out only backlog Todos whose start is ahead", () => {
    const future = "2027-06-01T09:00:00.000Z";
    const running = store.createWorkItem({ title: "s-running-future", startAt: future });
    const closed = store.createWorkItem({ title: "s-done-future", startAt: future });
    db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run("executing", running.id);
    db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run("done", closed.id);
    expect(on("start=ready&zone=UTC", "s")).toEqual(
      ["day-today", "day-yesterday", "done-future", "none", "running-future", "time-last-week", "time-now", "time-past"],
    );
    // A day already begun in a zone ahead of UTC.
    expect(on("start=ready&zone=Pacific/Auckland", "s")).toContain("day-tomorrow");
  });

  it("a Todo returns to a ready board once its start passes", () => {
    expect(on("start=ready&zone=UTC", "s", NOW)).not.toContain("time-ahead");
    expect(on("start=ready&zone=UTC", "s", NOW + 1)).toContain("time-ahead");
  });

  it("totals and paging follow a date filter", () => {
    withNow(NOW, () => {
      const parsed = read("due=today&zone=UTC");
      if (!parsed.ok) throw new Error(parsed.error);
      const page = store.queryWorkItems({ ...parsed.value.filter, rootDepartment: undefined, limit: 2, offset: 0 });
      expect(page.total).toBe(5);
      expect(page.totals.backlog).toBe(5);
      expect(page.workItems).toHaveLength(2);
      expect(page.nextOffset).toBe(2);
    });
  });

  it("reads a timed date's day in the zone: ahead of UTC and behind it", () => {
    // 23:59:59.999Z on the 17th is already the 18th in Auckland (UTC+13) and still the 17th in Los Angeles (UTC-8).
    expect(on("due=2026-12-18..2026-12-18&zone=Pacific/Auckland", "d")).toContain("time-late-today");
    // 10:59Z is still the 17th in Auckland; 11:00Z is the 18th. The fixtures have 8:00Z on the 10th and 11:59Z on the 17th.
    expect(on("due=2026-12-17..2026-12-17&zone=Pacific/Auckland", "d")).not.toContain("time-late-today");
    expect(on("due=2026-12-17..2026-12-17&zone=America/Los_Angeles", "d")).toEqual(expect.arrayContaining(["time-late-today", "time-now"]));
    // 00:00Z on the 18th is the evening of the 17th in Los Angeles.
    expect(on("due=2026-12-17..2026-12-17&zone=America/Los_Angeles", "d")).toContain("time-tomorrow");
    expect(on("due=2026-12-18..2026-12-18&zone=America/Los_Angeles", "d")).not.toContain("time-tomorrow");
    // A whole day is its own day in every zone.
    for (const zone of ["Pacific/Auckland", "America/Los_Angeles", "UTC"]) {
      expect(on(`due=2026-12-18..2026-12-18&zone=${zone}`, "d")).toContain("day-tomorrow");
      expect(on(`due=2026-12-18..2026-12-18&zone=${zone}`, "d")).not.toContain("day-today");
    }
  });

  it("reads today in the zone", () => {
    // At 2026-12-17T12:00Z it is the 18th 01:00 in Auckland and the 17th 04:00 in Los Angeles.
    expect(on("start=today&zone=Pacific/Auckland", "s")).toEqual(["day-tomorrow", "time-ahead", "time-late-today", "time-now", "time-past", "time-tomorrow"]);
    expect(on("start=today&zone=America/Los_Angeles", "s")).toEqual(["day-today", "time-ahead", "time-late-today", "time-now", "time-past", "time-tomorrow"]);
    expect(on("start=later&zone=Pacific/Auckland", "s")).not.toContain("day-tomorrow");
    expect(on("due=overdue&zone=Pacific/Auckland", "d")).toContain("day-today");
  });

  describe("across a daylight-saving change", () => {
    // New York springs forward on 2027-03-14: that day is 23 hours long, and 04:00Z the 14th is 00:00 EST, 04:00Z the 15th 00:00 EDT.
    const dst: Record<string, string> = {};
    beforeAll(() => {
      for (const [title, at] of [
        ["before", "2027-03-14T04:59:59.999Z"],
        ["start", "2027-03-14T05:00:00.000Z"],
        ["end", "2027-03-15T03:59:59.999Z"],
        ["after", "2027-03-15T04:00:00.000Z"],
      ] as const) dst[title] = store.createWorkItem({ title: `dst-${title}`, dueAt: at }).id;
    });
    const day = (qs: string) => titles(qs).filter((title) => title.startsWith("dst-")).sort();
    it("a day is 23 hours long on the day clocks go forward", () => {
      expect(day("due=2027-03-14..2027-03-14&zone=America/New_York")).toEqual(["dst-end", "dst-start"]);
      expect(day("due=2027-03-13..2027-03-13&zone=America/New_York")).toEqual(["dst-before"]);
      expect(day("due=2027-03-15..2027-03-15&zone=America/New_York")).toEqual(["dst-after"]);
      expect(day("due=2027-03-14..2027-03-15&zone=America/New_York")).toEqual(["dst-after", "dst-end", "dst-start"]);
    });
    it("and 25 hours long when they go back", () => {
      // 2027-11-07: 04:00Z is 00:00 EDT, and 05:00Z the 8th is 00:00 EST.
      const hours = ["2027-11-07T03:59:59.999Z", "2027-11-07T04:00:00.000Z", "2027-11-08T04:59:59.999Z", "2027-11-08T05:00:00.000Z"];
      hours.forEach((at, index) => store.createWorkItem({ title: `back-${index}`, dueAt: at }));
      const back = (qs: string) => titles(qs).filter((title) => title.startsWith("back-"));
      expect(back("due=2027-11-07..2027-11-07&zone=America/New_York")).toEqual(["back-1", "back-2"]);
      expect(back("due=2027-11-08..2027-11-08&zone=America/New_York")).toEqual(["back-3"]);
    });
    it("`week` straddling the change keeps every day", () => {
      expect(on("due=week&zone=America/New_York", "dst", Date.parse("2027-03-12T17:00:00.000Z")).sort()).toEqual(["after", "before", "end", "start"]);
    });
  });

  it("reads a due date written in another format by an older writer", () => {
    const item = store.createWorkItem({ title: "legacy-due" });
    db.prepare("UPDATE work_items SET due_at = ? WHERE id = ?").run("2026-12-17T14:00:00+02:00", item.id);
    const plain = store.createWorkItem({ title: "legacy-plain" });
    db.prepare("UPDATE work_items SET due_at = ? WHERE id = ?").run("2026-12-18", plain.id);
    const junk = store.createWorkItem({ title: "legacy-junk" });
    db.prepare("UPDATE work_items SET due_at = ? WHERE id = ?").run("someday", junk.id);
    const hit = (qs: string) => titles(qs).filter((title) => title.startsWith("legacy-"));
    expect(hit("due=2026-12-17..2026-12-17&zone=UTC")).toEqual(["legacy-due"]);
    expect(hit("due=2026-12-18..2026-12-18&zone=UTC")).toEqual(["legacy-plain"]);
    expect(hit("due=none")).toEqual([]);
    expect(hit("due=..2030-01-01&zone=UTC")).toEqual(["legacy-due", "legacy-plain"]);
  });

  it("start and due AND with each other and with match", () => {
    expect(on("start=none&due=today&zone=UTC", "s")).toEqual([]);
    expect(titles("is.priority=2&start=none").length).toBeGreaterThan(0);
  });

  it.each([
    ["start=soon", "start"],
    ["due=ready", "due"],
    ["due=later", "due"],
    ["start=overdue", "start"],
    ["start=..", "start"],
    ["start=2026-12-18..2026-12-17", "start"],
    ["due=2026-02-30..2026-03-01", "due"],
    ["due=2026-12-1..", "due"],
    ["start=today&start=week", "start"],
    ["due=", "due"],
    ["start=today&zone=Mars/Olympus", "zone"],
    ["due=today&zone=%2B01:00", "zone"],
  ])("%s is a 400 naming %s", (qs, name) => {
    expect(refused(qs)).toContain(name);
  });

  it("without start or due, zone is not read; with them it defaults to the host's", () => {
    expect(read("zone=Mars/Olympus").ok).toBe(true);
    expect(read("due=today").ok).toBe(true);
  });

  it("no longer reads startable", () => {
    const parsed = read("startable=true");
    expect(parsed.ok && (parsed.value.filter as Record<string, unknown>).startable).toBeUndefined();
    expect(parsed.ok && parsed.value.filter.start).toBeUndefined();
  });
});
