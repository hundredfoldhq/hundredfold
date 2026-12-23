import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { setDepartmentArchived } from "../../work-items/department-archive.js";
import { boardHues, PERSONAL_HUE, SHARED_HUES } from "../board-hues.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, startCalendar, stopCalendar } from "./placement-harness.js";

/** Which colour is which board (plan call C98): worked out over every board, and told only of what a reader may read. */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");

/** `slug`, made on day `day` of January 2020. */
const made = (slug: string, day: number) => db.prepare(
  "INSERT INTO departments (slug, prefix, created_at) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET created_at = excluded.created_at",
).run(slug, `Z${slug.replace("hue-", "").charAt(0).toUpperCase()}Z`, `2020-01-${String(day).padStart(2, "0")}T00:00:00.000Z`);

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  await createTodo({ title: "seed", department: "platform" });
  await createTodo({ title: "seed", department: "home" });
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  db.prepare("DELETE FROM department_archives").run();
  db.prepare("DELETE FROM departments WHERE prefix LIKE 'Z_Z'").run();
});

describe("the hues", () => {
  it("go to the shared boards in the order they were made, then repeat, and violet is for personal ones", () => {
    ["a", "b", "c", "d", "e", "f"].forEach((slug, index) => made(`hue-${slug}`, index + 1));
    made("hue-x", 3);
    makePrivate(db, "hue-x", { personalOwner: "@operator" });
    const hueOf = boardHues(db);
    expect(["a", "b", "c", "d", "e", "f"].map((slug) => hueOf(`hue-${slug}`))).toEqual([1, 2, 3, 4, 5, 1]);
    expect(SHARED_HUES).toBe(5);
    expect(hueOf("hue-x")).toBe(PERSONAL_HUE);
  });

  it("stay as they are when a board is added, archived or made private, and break a tie by slug", () => {
    made("hue-b", 1);
    made("hue-a", 1);
    made("hue-c", 2);
    const before = ["hue-a", "hue-b", "hue-c"].map(boardHues(db));
    expect(before).toEqual([1, 2, 3]);
    made("hue-new", 9);
    setDepartmentArchived(db, "hue-a", true, "TSK");
    makePrivate(db, "hue-b");
    expect(["hue-a", "hue-b", "hue-c"].map(boardHues(db))).toEqual(before);
  });
});

interface Reply { blocks: Array<{ todoId?: string; board?: string }>; boards: Array<{ slug: string; hue: number }> }

const callerOf = (employee: string): Record<string, string> => {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:hues", employee } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
};
const read = async (who?: Record<string, string>) =>
  (await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, who), 200)) as unknown as Reply;

describe("what the calendar's reply says of a board", () => {
  it("is its slug on each thing, and its hue once", async () => {
    await planned("open work", { estimateMin: 60 }, { department: "platform" });
    const reply = await read();
    const board = reply.blocks[0]!.board!;
    expect(board).toBe("platform");
    expect(reply.boards).toEqual([expect.objectContaining({ slug: "platform", hue: boardHues(db)("platform") })]);
  });

  it("is nothing of a board the reader is not on, and the same hue as everyone else's for the ones they are", async () => {
    makePrivate(db, "home");
    await planned("open work", { estimateMin: 60 }, { department: "platform" });
    await planned("kept to itself", { estimateMin: 60 }, { department: "home" });
    const [all, some] = [await read(), await read(callerOf("insider"))];
    expect(all.boards.map(({ slug }) => slug).sort()).toEqual(["home", "platform"]);
    expect(some.boards).toEqual(all.boards.filter(({ slug }) => slug === "platform"));
    const hidden = some.blocks.filter(({ todoId }) => !todoId);
    expect(hidden).toHaveLength(1);
    expect(hidden[0]).not.toHaveProperty("board");
    expect(JSON.stringify(some)).not.toContain('"home"');
  });
});
