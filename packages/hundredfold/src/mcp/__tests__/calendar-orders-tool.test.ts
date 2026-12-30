import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, expectStatus, MONDAY, planned, startCalendar, stopCalendar } from "../../calendar/__tests__/placement-harness.js";
import { clearPrivacy, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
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
    expect(set).toContain(`Order: comes after ${write} Write [${order}].`);
    const version = () => db.prepare("SELECT version FROM work_items WHERE id = ?").get(send);
    const before = version();
    expect(await setTodo(send)).toContain(`comes after ${write} Write [${order}].`);
    expect(await setTodo(write)).toContain(`Order: ${send} Send comes after it [${order}].`);
    expect(version()).toEqual(before);
    const removed = await setTodo(send, { orders: [{ do: "remove", order }] });
    expect(removed).toContain(`${send} on the calendar of @operator`);
    expect(removed).not.toContain("Order:");
  });

  it("are set aside, counted again and replaced, and a link is said to be one", async () => {
    const [write, send, draft] = [await todo("Write"), await todo("Send"), await todo("Draft")];
    await link(write, send);
    const scheduled = await setTodo(send, { autoSchedule: true, estimateMin: 30 });
    expect(scheduled).toContain(`Order: blocked by ${write} Write [link:${write}].`);
    expect(await setTodo(send, { orders: [{ do: "set_aside", order: `link:${write}` }] })).toContain(`[link:${write}, set aside]`);
    expect(await setTodo(send, { orders: [{ do: "count", order: write }] })).toContain(`[link:${write}].`);
    expect(await setTodo(send, { orders: [{ do: "remove", order: `link:${write}` }] })).toContain("A Blocked by link is removed from the Todo's links");
    const replaced = await setTodo(send, { orders: [{ do: "replace", order: write, earlier: draft }] });
    expect(replaced).toContain(`blocked by ${write} Write [link:${write}, set aside]`);
    expect(replaced).toContain(`must come after ${draft} Draft [${idIn(replaced, "ord")}]`);
  });

  it("says a held one is for a person, and a closed one is only said to be cancelled", async () => {
    const [write, send, post] = [await todo("Write"), await todo("Send"), await todo("Post")];
    await setTodo(send, { orders: [{ do: "set", earlier: write, kind: "must_after" }] });
    await setTodo(post, { orders: [{ do: "set", earlier: write, kind: "after" }] });
    await expectStatus(call("POST", `/api/work-items/${write}/status`, { status: "cancelled" }), 200);
    const held = await setTodo(send);
    expect(held).toMatch(new RegExp(`must come after ${write} Write \\[ord_[0-9a-f-]+, cancelled\\]\\. Held: .+ a person has to choose`));
    expect(await setTodo(post)).toMatch(new RegExp(`comes after ${write} Write \\[ord_[0-9a-f-]+, cancelled\\]\\.`));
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
    expect(told).toContain("comes after a Todo you can't open [ord_");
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
    expect(told).toContain("comes after a Todo you can't open [ord_");
    expect(told).not.toContain("zebrafish");
    const unknown = await setTodo(mine, { orders: [{ do: "set", earlier: "HOM-999", kind: "after" }] }, held.client);
    expect(await setTodo(mine, { orders: [{ do: "set", earlier: theirs, kind: "after" }] }, held.client)).toBe(unknown);
  });
});

describe("a repeat's orders", () => {
  it("are set as it is made and by a change that applies at once, and are listed with both ends", async () => {
    const warm = idIn(await newRepeat("Warm-up"), "ser");
    const made = await newRepeat("Practice", { orders: [{ do: "set", earlier: warm, kind: "after" }] });
    const practice = idIn(made, "ser");
    expect(made).toContain(`Order: comes after "Warm-up" (repeat ${warm}) [${idIn(made, "ord")}].`);
    const changed = await repeats({ id: practice, orders: [{ do: "set", earlier: warm, kind: "must_after" }] });
    expect(changed).toContain(`must come after "Warm-up" (repeat ${warm})`);
    expect(changed).toContain("An order applies at once, to its open Todos too.");
    expect(changed).not.toContain("from now on");
    const listed = await repeats();
    expect(listed).toContain(`"Practice" (repeat ${practice}) must come after it`);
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
    expect(await setTodo(second)).toMatch(new RegExp(`comes after ${first} Warm-up \\[ord_[0-9a-f-]+, set on its repeat\\]`));
  });
});
