import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-boardperson-"));

/**
 * T101 (call C78) beside the person on a personal board. Two owner accounts, the first confirmed as the operator: a Todo on
 * each one's own personal board has that board's owner as its person, and the other owner can neither see nor change it.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);
const personOf = async (id: string) => {
  const { getWorkItem } = await import("../../work-items/store.js");
  const row = h.db.prepare("SELECT person FROM todo_people WHERE todo_id = ?").pluck().get(id) as string | undefined;
  return { humanAssignee: getWorkItem(id)?.humanAssignee ?? null, row: row ?? null };
};

describe("the person on each owner's personal board", () => {
  it("is that board's owner, whichever of the two owners it is", async () => {
    const owners = h.db.prepare("SELECT department, personal_owner AS owner FROM board_privacy WHERE department IN (?, ?)").all(s.opBoard, s.otherBoard) as Array<{ department: string; owner: string }>;
    const ownerOf = (board: string) => owners.find((row) => row.department === board)?.owner;
    expect(ownerOf(s.otherBoard)).toBe(s.other.slot);
    expect(ownerOf(s.opBoard)).toBeTruthy();
    expect(ownerOf(s.opBoard)).not.toBe(s.other.slot);
    // A Todo made on each: the person is the one whose board it is, and a sub-Todo has the same.
    const mine = await as("op", "POST", "/api/work-items", { title: "Heron-fill", department: s.opBoard });
    const theirs = await as("other", "POST", "/api/work-items", { title: "Otter-fill", department: s.otherBoard });
    const sub = await as("other", "POST", "/api/work-items", { title: "Otter-sub", parentId: theirs.body.workItem.id });
    expect([mine.status, theirs.status, sub.status]).toEqual([201, 201, 201]);
    const [mineId, theirsId, subId] = [mine.body.workItem.id, theirs.body.workItem.id, sub.body.workItem.id] as string[];
    expect((await personOf(theirsId)).row).toBe(s.other.slot);
    expect((await personOf(subId)).row).toBe(s.other.slot);
    const operatorsPerson = await personOf(mineId);
    expect([operatorsPerson.humanAssignee, operatorsPerson.row]).toSatisfy(([assignee, row]: [string | null, string | null]) => [assignee, row].includes(ownerOf(s.opBoard)!) || (assignee ?? row) === "@operator");
    expect(operatorsPerson.row).not.toBe(s.other.slot);
  });

  it("is neither seen nor changed by the other owner, and the board's owner changes nothing either", async () => {
    const made = await as("op", "POST", "/api/work-items", { title: "Heron-fixed", department: s.opBoard });
    const id = made.body.workItem.id as string;
    const before = await personOf(id);
    // Not seen: every route that names it answers as for a Todo that does not exist (the page itself 404s).
    for (const [method, url, body] of [
      ["GET", `/api/work-items/${id}`, undefined],
      ["PUT", `/api/work-items/${id}/person`, { person: s.other.slot }],
      ["PUT", `/api/work-items/${id}/person`, { person: null }],
      ["PATCH", `/api/work-items/${id}`, { humanAssignee: s.other.slot }],
    ] as const) {
      const reply = await as("other", method, url, body);
      const missing = await as("other", method, url.replace(id, "PER-99999"), body);
      expect([method, url.replace(id, "<id>"), reply.status]).toEqual([method, url.replace(id, "<id>"), missing.status]);
      expect(reply.text.split(id).join("<id>")).toBe(missing.text.split("PER-99999").join("<id>"));
    }
    expect((await as("other", "GET", `/api/work-items/${id}`)).status).toBe(404);
    expect(await personOf(id)).toEqual(before);
    // The owner of the board may not hand it to the other either: the person on a personal board is fixed.
    const change = await as("op", "PUT", `/api/work-items/${id}/person`, { person: s.other.slot });
    expect([409, 404, 400]).toContain(change.status);
    expect(await personOf(id)).toEqual(before);
    // And moving one onto the other owner's board does not leave the operator's name on it.
    const moved = await as("other", "POST", "/api/work-items", { title: "Otter-moved", department: s.otherBoard });
    expect((await personOf(moved.body.workItem.id)).row).toBe(s.other.slot);
  });
});

describe("a Todo made on a board its maker is not on", () => {
  it("is refused when it is aimed at the other owner's personal board, by an owner and by a browser with no account, and nothing is made", async () => {
    const paired = await w.pairBrowser(h, "Kitchen tablet");
    const count = (): number => h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get() as number;
    const before = count();
    for (const [who, board] of [["other", s.opBoard], ["op", s.otherBoard]] as const) {
      const reply = await as(who, "POST", "/api/work-items", { title: "Not-mine", department: board });
      expect([who, reply.status, reply.body.code]).toEqual([who, 409, "private_board_move"]);
      expect(reply.text).not.toContain(board);
    }
    const byPaired = await h.request("POST", "/api/work-items", { cookie: paired, body: { title: "Not-mine", department: s.opBoard } });
    expect([byPaired.status, byPaired.body.code]).toEqual([409, "private_board_move"]);
    expect(count()).toBe(before);
    // Their own board, and an ordinary one, are still open to them.
    expect((await as("op", "POST", "/api/work-items", { title: "Mine", department: s.opBoard })).status).toBe(201);
    expect((await as("other", "POST", "/api/work-items", { title: "Shared", department: "ops" })).status).toBe(201);
  });
});
