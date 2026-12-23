import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, expectStatus, MONDAY } from "./placement-harness.js";
import { employee, emptyRig, OPERATOR, slot, startRig, stopRig, type Rig } from "./bring-over-harness.js";
import { busy, calendarText, connect, dump, files, override, putFile, SECRET, turnOnOwn, WORDS } from "./bring-over-fixtures.js";

/**
 * Bring over, what it refuses and what a mistake could cost (call C80, T103): who may press it, a plan that is not the one
 * that was shown, a crash between the steps, and that no token turns up in anything said or logged.
 */

vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

let rig: Rig;
let ana: string;
let logged: string[];

beforeAll(async () => {
  rig = await startRig();
  ana = slot(rig.ana);
}, 60_000);
afterAll(stopRig);
beforeEach(async () => {
  emptyRig(rig);
  turnOnOwn(rig);
  const { logger } = await import("../../shared/logger.js");
  logged = [];
  for (const level of ["info", "warn", "error", "debug"] as const) vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
});
afterEach(() => vi.restoreAllMocks());

const preview = async () => expectStatus(rig.press({ preview: true }), 200);
const everything = () => ({ rows: dump(rig), files: files(rig).map((file) => [file, fs.readFileSync(file, "utf-8")]) });
const typed = (): void => { busy(rig, ana); override(rig, ana, "2027-01-05"); connect(rig, ana); putFile(rig, ana); };

/** The reply of a press, and nothing at all of anybody's changed by it. */
async function refusedWith(press: ReturnType<Rig["press"]>, status: number, code?: string) {
  const before = everything();
  const reply = await press;
  expect([reply.status, code === undefined ? undefined : reply.body?.code], JSON.stringify(reply.body)).toEqual([status, code]);
  expect(everything()).toEqual(before);
  return reply;
}

describe("who may press it (call 1)", () => {
  beforeEach(typed);

  it("is the chosen account alone, from its own signed-in browser", async () => {
    const asTool = await employee();
    const bearer = { authorization: "Bearer test-token" };
    const { ACT_AS_HEADER } = await import("../../gateway/auth.js");
    await refusedWith(rig.press({ preview: true }, asTool), 403, "bring_over_own_account_only");
    await refusedWith(rig.press({ preview: true }, bearer), 403, "bring_over_own_account_only");
    // A connector replays an account's request under the gateway's own token, naming it.
    // Here there is no accounts runtime to name it, so it is no account at all; where there is, the browser check refuses it.
    await refusedWith(rig.press({ preview: true }, { ...bearer, [ACT_AS_HEADER]: ana }), 403, "calendar_sign_in_required");
    await refusedWith(rig.press({ preview: true }, rig.browser(rig.ben)), 403, "bring_over_own_account_only");
    // And with accounts to name, the replayed request is the chosen account's by name but not by browser.
    (rig.h.context as { accounts?: unknown }).accounts = { getDb: () => rig.db };
    await refusedWith(rig.press({ preview: true }, { ...bearer, [ACT_AS_HEADER]: ana }), 403, "bring_over_own_account_only");
    (rig.h.context as { accounts?: unknown }).accounts = undefined;
    expect((await rig.press({ preview: true }, {})).status).toBeGreaterThanOrEqual(400);
    expect((await rig.press({ preview: true })).status).toBe(200);
  });

  it("is refused for every body it may not be sent, whoever sends it", async () => {
    await refusedWith(rig.press({ preview: "yes" }), 400, "calendar_invalid");
    await refusedWith(rig.press({}), 400, "calendar_invalid");
    await refusedWith(rig.press({ fingerprint: 7 }), 400, "calendar_invalid");
  });

  it("waits for the choice to be confirmed where several owners share the instance, and not where there is one", async () => {
    rig.db.prepare("UPDATE calendar_operator_account SET confirmed_at = NULL").run();
    await refusedWith(rig.press({ preview: true }), 409, "operator_account_confirm");
    const users = await import("../../accounts/users.js");
    users.updateUser(rig.db, rig.ben, { status: "disabled" });
    expect((await rig.press({ preview: true })).status).toBe(200);
    users.updateUser(rig.db, rig.ben, { status: "active" });
    const account = await import("../operator-account.js");
    account.setOperatorAccount(rig.db, rig.ana, OPERATOR, new Date().toISOString(), { confirm: true });
  });

  it("needs an account that is chosen", async () => {
    const account = await import("../operator-account.js");
    account.setOperatorAccount(rig.db, null, OPERATOR);
    await refusedWith(rig.press({ preview: true }), 409, "operator_account_not_chosen");
    account.setOperatorAccount(rig.db, rig.ana, OPERATOR, new Date().toISOString(), { confirm: true });
  });
});

describe("a plan that is not the one that was shown (call 8)", () => {
  it("moves nothing, answers 409 with the new preview, and the new fingerprint then does it", async () => {
    busy(rig, ana);
    const seen = await preview();
    busy(rig, ana, { title: "another" });
    const before = everything();
    const stale = await rig.press({ fingerprint: seen.fingerprint });
    expect([stale.status, stale.body.code]).toEqual([409, "bring_over_changed"]);
    expect(stale.body.preview.moves.calendar_busy_blocks).toBe(2);
    expect(stale.body.preview.fingerprint).not.toBe(seen.fingerprint);
    expect(everything()).toEqual(before);
    await expectStatus(rig.press({ fingerprint: stale.body.preview.fingerprint }), 200);
  });

  it("finds it out inside the transaction, when it changed after the check before it, and takes back the token it copied", async () => {
    busy(rig, ana);
    connect(rig, ana);
    const { bringOver, previewBringOver } = await import("../bring-over.js");
    const ctx = { db: rig.db, home: rig.home, config: rig.h.context.getConfig() };
    const seen = previewBringOver(ctx, ana);
    let late = "";
    const outcome = bringOver(ctx, ana, seen.fingerprint, { actor: ana, source: "web" }, { afterTokenCopied: () => void (late = busy(rig, ana, { title: "late" })) });
    expect(outcome.kind).toBe("stale");
    expect(outcome.preview.moves.calendar_busy_blocks).toBe(2);
    // Nothing moved, and the copy of the token file is gone: there is the one file, the connection's own.
    expect(rig.db.prepare("SELECT owner FROM calendar_busy_blocks ORDER BY id").pluck().all()).toEqual([ana, ana]);
    expect(rig.db.prepare("SELECT COUNT(*) FROM calendar_changes").pluck().get()).toBe(0);
    expect(rig.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual([ana]);
    expect(files(rig).filter((file) => file.includes("/secrets/calendar/"))).toHaveLength(1);
    expect(late).not.toBe("");
  });
});

describe("an account whose words have nowhere to go (call 2)", () => {
  let board: Record<string, unknown>;
  beforeEach(() => {
    board = rig.db.prepare("SELECT * FROM board_privacy WHERE personal_owner = ?").get(OPERATOR) as Record<string, unknown>;
    rig.db.prepare("DELETE FROM board_privacy WHERE personal_owner = ?").run(OPERATOR);
  });
  afterEach(() => {
    rig.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
      .run(board.department, board.private, board.personal_owner, board.changed_by, board.changed_at, board.created_by);
  });

  it("stops and says so, makes no board of its own, and changes nothing", async () => {
    busy(rig, ana);
    const refused = await refusedWith(rig.press({ preview: true }), 409, "no_personal_board");
    expect(refused.body.error).toContain("personal board");
    await refusedWith(rig.press({ fingerprint: "anything" }), 409, "no_personal_board");
    expect(rig.db.prepare("SELECT COUNT(*) FROM board_privacy WHERE personal_owner = ?").pluck().get(OPERATOR)).toBe(0);
  });

  it("is not in the way of what has no words to hide", async () => {
    busy(rig, ana, { title: null });
    const seen = await preview();
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
  });
});

describe("a crash between the steps loses no connection (never print, log or return a token)", () => {
  const ctx = () => ({ db: rig.db, home: rig.home, config: rig.h.context.getConfig() });
  const author = () => ({ actor: ana, source: "web" as const });
  const tokens = async (owner: string) => (await import("../google/token-files.js")).readTokens(rig.home, owner);

  async function crashAt(seam: "afterTokenCopied" | "afterRows"): Promise<void> {
    const { bringOver, previewBringOver } = await import("../bring-over.js");
    const seen = previewBringOver(ctx(), ana);
    expect(() => bringOver(ctx(), ana, seen.fingerprint, author(), { [seam]: () => { throw new Error("crash"); } })).toThrow("crash");
  }

  it("between writing the token file and changing the rows", async () => {
    busy(rig, ana);
    connect(rig, ana);
    const before = dump(rig);
    await crashAt("afterTokenCopied");
    // Nothing moved: the connection is where it was, and its file is there, with a spare copy beside it.
    expect(dump(rig)).toEqual(before);
    expect(await tokens(ana)).toEqual(SECRET);
    // Pressing again finishes it.
    const seen = await preview();
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(await tokens(OPERATOR)).toEqual(SECRET);
    expect(await tokens(ana)).toBeUndefined();
  });

  it("between changing the rows and deleting the old file", async () => {
    busy(rig, ana);
    connect(rig, ana);
    await crashAt("afterRows");
    expect(rig.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual([OPERATOR]);
    expect(await tokens(OPERATOR)).toEqual(SECRET);
    // The old file is a spare, and the connection still works from the new one.
    expect(await tokens(ana)).toEqual(SECRET);
    const second = await rig.press({ preview: true });
    expect([second.status, second.body.code]).toEqual([409, "nothing_to_bring"]);
  });

  it("between the rows and the calendar file, which pressing again carries over", async () => {
    busy(rig, ana);
    putFile(rig, ana);
    await crashAt("afterRows");
    expect(fs.existsSync(`${rig.home}/calendar/operator.md`)).toBe(false);
    const seen = await preview();
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    expect(fs.readFileSync(`${rig.home}/calendar/operator.md`, "utf-8")).toBe(calendarText());
  });

  it("is never said in an answer, a log line or an error", async () => {
    typed();
    connect(rig, OPERATOR, "theirs@example.test");
    const seen = await preview();
    const replies = [seen, await rig.press({ fingerprint: "stale" }), await rig.press({ fingerprint: seen.fingerprint }), await rig.press({ preview: true })].map((reply) => ("body" in reply ? reply.body : reply));
    expect(JSON.stringify(replies)).not.toContain("SECRET");
    expect(logged.join("\n")).not.toContain("SECRET");
    await crashAt("afterTokenCopied").catch((error: Error) => expect(error.message).not.toContain("SECRET"));
  });
});

describe("an earlier change of the other calendar", () => {
  it("is not undone afterwards, and says why", async () => {
    const mine = rig.browser(rig.ana);
    const made = await expectStatus(call("POST", "/api/calendar/busy", { owner: ana, start: `${MONDAY}T12:00:00.000Z`, end: `${MONDAY}T13:00:00.000Z`, title: WORDS.title }, mine), 201);
    const change = { id: rig.db.prepare("SELECT id FROM calendar_changes WHERE owner = ? AND entity = 'busy'").pluck().get(ana) as string };
    const seen = await preview();
    await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
    const undone = await call("POST", `/api/calendar/changes/${change.id}/undo`, {}, mine);
    expect([undone.status, undone.body.code]).toEqual([409, "calendar_change_superseded"]);
    expect(undone.body.error).toContain("brought over");
    expect(rig.db.prepare("SELECT owner FROM calendar_busy_blocks WHERE id = ?").pluck().get(made.busy.id)).toBe(OPERATOR);
  });
});

describe("what it does not carry", () => {
  it("leaves a word's old reason behind, and the other calendar's file readable", async () => {
    busy(rig, ana);
    putFile(rig, ana);
    override(rig, ana, "2027-01-05", WORDS.reason);
    const seen = await preview();
    expect(JSON.stringify(seen)).toContain(WORDS.file);
    expect(JSON.stringify({ ...seen, named: undefined })).not.toContain(WORDS.title);
    expect(JSON.stringify(seen.moves)).not.toContain("zebrafish");
  });
});
