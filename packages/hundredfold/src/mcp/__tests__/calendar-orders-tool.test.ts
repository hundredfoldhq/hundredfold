import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, expectStatus, MONDAY, planned, startCalendar, stopCalendar } from "../../calendar/__tests__/placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import { boardsOfSession } from "../../calendar/privacy/marks.js";
import { mcpClient, type McpClient } from "../../calendar/__tests__/mcp-client.js";
import { clean, link, todo } from "../../calendar/orders/__tests__/harness.js";
import { writeScopedOrg } from "../../gateway/__tests__/department-scope-harness.js";

/** Orders through the `calendar` tool, over the calendar's real routes (contracts/http.md, "Agents"). Names are invented. */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let ana: string;
let agent: McpClient;

async function session(employee = "route-worker"): Promise<{ id: string; client: McpClient }> {
  const { id } = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  recordRequester(db, id, { person: "@operator", source: "started", scopeBoard: null });
  return { id, client: await mcpClient(id) };
}

beforeAll(async () => {
  const harness = await startCalendar();
  ({ db, registry } = harness);
  writeScopedOrg();
  (await import("../../gateway/org-registry.js")).refreshOrg(harness.context.getConfig());
  const { createUser } = await import("../../accounts/users.js");
  ana = `user:${createUser(db, { email: "ana@example.test", displayName: "Ana", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id}`;
}, 60_000);
afterAll(stopCalendar);
beforeEach(async () => {
  clean(db);
  clearPrivacy(db);
  agent = (await session()).client;
});

const setTodo = (todoId: string, args?: Record<string, unknown>, client = agent) => client.calendar({ op: "set_todo", todoId, ...(args ? { args } : {}) });
const repeats = (args?: Record<string, unknown>, client = agent) => client.calendar({ op: "repeat", ...(args ? { args } : {}) });
const read = (client = agent) => client.calendar({ op: "read", from: MONDAY, to: "2027-01-10" });
const idIn = (text: string, prefix: string): string => new RegExp(`${prefix}_[0-9a-f-]+`).exec(text)![0];
const newRepeat = (title: string, extra: Record<string, unknown> = {}) =>
  repeats({ board: "platform", template: { title }, rule: { freq: "daily" }, kind: "must_do", startsOn: MONDAY, ...extra });

describe("a Todo's orders", () => {
  it("are set, read with nothing written, and taken off, each said in words", async () => {
    const [write, send] = [await todo("Write"), await todo("Send")];
    const set = await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    const order = idIn(set, "ord");
    expect(set.split("\n").slice(1)).toEqual([`Comes after ${write} Write [${order}]`]);
    const version = () => db.prepare("SELECT version FROM work_items WHERE id = ?").get(send);
    const before = version();
    expect((await setTodo(send)).split("\n").slice(1)).toEqual([`Comes after ${write} Write [${order}]`]);
    expect((await setTodo(write)).split("\n").slice(1)).toEqual([`${send} Send comes after it [${order}]`]);
    expect(version()).toEqual(before);
    const removed = await setTodo(send, { orders: [{ do: "remove", order }] });
    expect(removed).toContain(`${send} on the calendar of @operator`);
    expect(removed.split("\n")).toHaveLength(1);
  });

  it("are read by the Todo's id alone, and anything more is a change the gateway judges", async () => {
    const write = await todo("Write");
    const version = () => db.prepare("SELECT version FROM work_items WHERE id = ?").get(write);
    const before = version();
    expect(await setTodo(write)).toContain(`${write} on the calendar of @operator`);
    expect(await agent.calendar({ op: "set_todo", todoId: write, owner: "@operator" })).toContain(`${write} on the calendar of @operator`);
    expect(await agent.calendar({ op: "set_todo", todoId: write, owner: "user:usr_000000000000" }))
      .toBe(`Error: ${write} is on the calendar of @operator: leave owner out`);
    expect(await agent.calendar({ op: "set_todo", todoId: write, reason: "as asked" })).toContain("must name at least one scheduling field");
    expect(await setTodo(write, { order: [{ do: "set", earlier: write, kind: "after" }] })).toContain("Unsupported field: order");
    expect(await setTodo(write, { confirm: false })).toContain("confirm must be true");
    expect(version()).toEqual(before);
  });

  it("are set aside, counted again and replaced, and a link is said to be one", async () => {
    const [write, send, draft] = [await todo("Write"), await todo("Send"), await todo("Draft")];
    await link(write, send);
    const scheduled = await setTodo(send, { autoSchedule: true, estimateMin: 30 });
    expect(scheduled).toContain(`\nBlocked by ${write} Write [link:${write}]`);
    expect(await setTodo(send, { orders: [{ do: "set_aside", order: `link:${write}` }] })).toContain(`[link:${write}], set aside`);
    expect(await setTodo(send, { orders: [{ do: "count", order: write }] })).toMatch(new RegExp(`\\[link:${write}\\]$`));
    expect(await setTodo(send, { orders: [{ do: "remove", order: `link:${write}` }] })).toContain("A Blocked by link is removed from the Todo's links");
    const replaced = await setTodo(send, { orders: [{ do: "replace", order: write, earlier: draft }] });
    expect(replaced).toContain(`\nBlocked by ${write} Write [link:${write}], set aside`);
    expect(replaced).toContain(`\nMust come after ${draft} Draft [${idIn(replaced, "ord")}]`);
  });

  it.each(["done", "cancelled"])("says from the earlier end that this one is %s, not the later one", async (status) => {
    const [write, send, post] = [await todo("Write"), await todo("Send"), await todo("Post")];
    await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    await setTodo(post, { orders: [{ do: "set", earlier: write, kind: "must_after" }] });
    await expectStatus(call("POST", `/api/work-items/${write}/status`, { status }), 200);
    const said = status === "done" ? "this one is done" : "this one was cancelled";
    const lines = (await setTodo(write)).split("\n").slice(1).map((line) => line.replace(/\[ord_[0-9a-f-]+\]/, "[order]"));
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([`${send} Send comes after it [order], ${said}`, `${post} Post must come after it [order], ${said}`]));
    // From the later end the same words would follow the earlier one's name, which they are true of.
    expect(await setTodo(send)).toMatch(new RegExp(`Comes after ${write} Write \\[\\S+\\], ${status}$`));
  });

  it("names the later one as the one that is not on the calendar, from both ends", async () => {
    const [write, send] = [await todo("Write"), await todo("Send")];
    await link(write, send);
    const said = `[link:${write}], not counted: the later one is not on the calendar`;
    expect((await setTodo(send)).split("\n").slice(1)).toEqual([`Blocked by ${write} Write ${said}`]);
    expect((await setTodo(write)).split("\n").slice(1)).toEqual([`${send} Send is blocked by it ${said}`]);
  });

  it("says a held one is for a person, and a closed one is only said to be cancelled", async () => {
    const [write, send, post] = [await todo("Write"), await todo("Send"), await todo("Post")];
    await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "must_after" }] });
    await setTodo(post, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    await expectStatus(call("POST", `/api/work-items/${write}/status`, { status: "cancelled" }), 200);
    const held = await setTodo(send);
    expect(held).toMatch(new RegExp(`\nMust come after ${write} Write \\[ord_[0-9a-f-]+\\], cancelled\nHeld: a person has to choose`));
    expect(await setTodo(post)).toMatch(new RegExp(`\nComes after ${write} Write \\[ord_[0-9a-f-]+\\], cancelled$`));
    expect(await setTodo(post)).not.toContain("goes ahead");
  });

  it("are refused in the gateway's words", async () => {
    const [write, send] = [await todo("Write"), await todo("Send")];
    await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    expect(await setTodo(write, { orders: [{ do: "set", earlier: send, kind: "after" }] }))
      .toMatch(new RegExp(`^Error: scheduling ${write} conflicted \\(409\\): .*${send}`));
    expect(await setTodo(send, { orders: [{ do: "set", earlier: "PLA-999", kind: "after" }] })).toMatch(/\(404\): No such Todo/);
  });

  it("show in a read: what set a block's place, and what a Todo with no time waits for", async () => {
    // Send is planned first, so the order is what moves it.
    const send = await planned("Send", { estimateMin: 60 }, { department: "platform" });
    const write = await planned("Write", { estimateMin: 60 }, { department: "platform" });
    const draft = await todo("Draft");
    const post = await planned("Post", { estimateMin: 60 }, { department: "platform" });
    await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    await setTodo(post, { orders: [{ do: "set", earlier: draft, kind: "must_after" }] });
    await expect.poll(async () => read(), { timeout: 10_000 }).toContain(`waiting for ${draft} Draft`);
    await expect.poll(async () => read(), { timeout: 10_000 }).toMatch(new RegExp(`Send \\[block \\S+, ${send}, after ${write} Write`));
  }, 30_000);
});

describe("what an agent may not open", () => {
  it("is a Todo you can't open, on the Todo and in the list of repeats, and cannot be named", async () => {
    const send = await todo("Send");
    const secret = await todo("zebrafish ledger", { department: "home" });
    await setTodo(send, { orders: [{ do: "set", earlier: secret, kind: "after" }] });
    makePrivate(db, "home", { personalOwner: ana });
    const told = await setTodo(send);
    expect(told).toContain("\nComes after a Todo you can't open [ord_");
    expect(told).not.toContain("zebrafish");
    expect(told).not.toContain(secret);
    expect(await setTodo(send, { orders: [{ do: "set", earlier: secret, kind: "must_after" }] })).toMatch(/\(404\): No such Todo/);
  });

  it("is the same for an agent held to one department, which gets the same refusal as for no such Todo", async () => {
    const mine = await todo("Send", { department: "side-project" });
    const theirs = await todo("zebrafish ledger", { department: "home" });
    await setTodo(mine, { orders: [{ do: "set", earlier: theirs, kind: "after" }] });
    const held = await session("side-dev");
    const told = await setTodo(mine, undefined, held.client);
    expect(told).toContain("\nComes after a Todo you can't open [ord_");
    expect(told).not.toContain("zebrafish");
    const unknown = await setTodo(mine, { orders: [{ do: "set", earlier: "HOM-999", kind: "after" }] }, held.client);
    expect(await setTodo(mine, { orders: [{ do: "set", earlier: theirs, kind: "after" }] }, held.client)).toBe(unknown);
  });
});

describe("a private board's words", () => {
  const PRIVATE = /^PRIVATE BOARD/;
  const reader = async () => {
    const granted = await session("eng-dev");
    return { ...granted, marks: () => boardsOfSession(db, granted.id) };
  };

  it("mark whoever is told an earlier or a later Todo's title, by a read and by the reply to a write", async () => {
    const send = await todo("Send");
    const secret = await todo("zebrafish ledger", { department: "home" });
    await setTodo(send, { orders: [{ do: "set", earlier: secret, kind: "after" }] });
    makePrivate(db, "home");
    grantEmployee(db, "home", "eng-dev");
    const byRead = await reader();
    const read = await setTodo(send, undefined, byRead.client);
    expect(read).toMatch(PRIVATE);
    expect(read).toContain(`Comes after ${secret} zebrafish ledger`);
    expect(byRead.marks()).toEqual(["home"]);
    const byWrite = await reader();
    expect(await setTodo(send, { estimateMin: 30 }, byWrite.client)).toContain("zebrafish ledger");
    expect(byWrite.marks()).toEqual(["home"]);
  });

  it("mark whoever is told the title of an earlier repeat on it", async () => {
    const secret = idIn(await newRepeat("zebrafish walk", { board: "side-project" }), "ser");
    await newRepeat("Practice", { orders: [{ do: "set", earlier: secret, kind: "after" }] });
    makePrivate(db, "side-project");
    grantEmployee(db, "side-project", "eng-dev");
    const listing = await reader();
    // Only the open board's repeats are asked for, so the private title reaches it through the order alone.
    const listed = await repeats({ board: "platform" }, listing.client);
    expect(listed).toContain(`Comes after "zebrafish walk" (repeat ${secret})`);
    expect(listing.marks()).toEqual(["side-project"]);
    expect(listed).toMatch(PRIVATE);
  });

  /** A read of the days after today, which name a repeat by its id and title and by no board. */
  const coming = (client: McpClient) => client.calendar({ op: "read", from: "2027-01-05", to: "2027-01-10" });
  const finishToday = async () => {
    for (const id of db.prepare("SELECT todo_id FROM calendar_occurrences").pluck().all() as string[]) {
      await expectStatus(call("POST", `/api/work-items/${id}/status`, { status: "done" }), 200);
    }
  };

  it("warn whoever reads a private repeat's days to come", async () => {
    await newRepeat("zebrafish walk", { board: "side-project", template: { title: "zebrafish walk", estimateMin: 30 } });
    await finishToday();
    makePrivate(db, "side-project");
    grantEmployee(db, "side-project", "eng-dev");
    const listing = await reader();
    const listed = await coming(listing.client);
    expect(listed).toContain("zebrafish walk");
    expect(listed).toMatch(PRIVATE);
    expect(listing.marks()).toEqual(["side-project"]);
  });

  it("take a repeat's board from a row only where the row says its title", async () => {
    const id = idIn(await newRepeat("zebrafish walk", { board: "side-project" }), "ser");
    const { seriesBoardsIn } = await import("../../calendar/privacy/detect.js");
    expect(seriesBoardsIn(db, { previews: [{ seriesId: id, title: "zebrafish walk", private: false }] })).toEqual(["side-project"]);
    expect(seriesBoardsIn(db, { previews: [{ seriesId: id, title: "", private: true }], atRisk: [{ seriesId: id, title: null }] })).toEqual([]);
  });

  it("warn whoever is told a private repeat is held", async () => {
    const write = await todo("Write");
    await newRepeat("zebrafish walk", { board: "side-project", orders: [{ do: "set", earlier: write, kind: "must_after" }] });
    await finishToday();
    await expectStatus(call("POST", `/api/work-items/${write}/status`, { status: "cancelled" }), 200);
    makePrivate(db, "side-project");
    grantEmployee(db, "side-project", "eng-dev");
    const listing = await reader();
    const listed = await coming(listing.client);
    expect(listed).toContain("zebrafish walk");
    expect(listed).toContain(write);
    expect(listed).toMatch(PRIVATE);
  });

  it("mark whoever lists a repeat that names one", async () => {
    const secret = await todo("zebrafish ledger", { department: "home" });
    await newRepeat("Practice", { orders: [{ do: "set", earlier: secret, kind: "must_after" }] });
    makePrivate(db, "home");
    grantEmployee(db, "home", "eng-dev");
    const listing = await reader();
    const listed = await repeats(undefined, listing.client);
    expect(listed).toMatch(PRIVATE);
    expect(listed).toContain(`Must come after ${secret} zebrafish ledger`);
    expect(listing.marks()).toEqual(["home"]);
  });
});

describe("a repeat's orders", () => {
  it("are set as it is made and by a change that applies at once, and are listed with both ends", async () => {
    const warm = idIn(await newRepeat("Warm-up"), "ser");
    const made = await newRepeat("Practice", { orders: [{ do: "set", earlier: warm, kind: "after" }] });
    const practice = idIn(made, "ser");
    expect(made).toContain(`\n  Comes after "Warm-up" (repeat ${warm}) [${idIn(made, "ord")}]`);
    const changed = await repeats({ id: practice, orders: [{ do: "set", earlier: warm, kind: "must_after" }] });
    expect(changed).toContain(`\n  Must come after "Warm-up" (repeat ${warm})`);
    expect(changed).toContain("An order applies at once, to its open Todos too.");
    expect(changed).not.toContain("from now on");
    const listed = await repeats();
    expect(listed).toContain(`\n  "Practice" (repeat ${practice}) must come after it`);
    expect(await repeats({ id: practice, paused: true, orders: [{ do: "set_aside", order: warm }] }))
      .toMatch(/from now on.+An order applies at once/);
    expect(await repeats({ id: practice, paused: false })).not.toContain("applies at once");
  });

  it("names a day's order as its repeat's on that day's Todo", async () => {
    const warm = idIn(await newRepeat("Warm-up"), "ser");
    await newRepeat("Practice", { orders: [{ do: "set", earlier: warm, kind: "after" }] });
    const days = db.prepare(`SELECT o.todo_id AS id, w.title FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id
      WHERE o.period_start = ?`).all(MONDAY) as Array<{ id: string; title: string }>;
    const [first, second] = ["Warm-up", "Practice"].map((title) => days.find((day) => day.title === title)!.id);
    expect(await setTodo(second)).toMatch(new RegExp(`\nComes after ${first} Warm-up \\[ord_[0-9a-f-]+\\], set on its repeat`));
  });
});
