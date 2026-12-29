import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-later-"));

/**
 * T102 (call C79), what was set for later, with a sign-in proxy's name on the request (`gateway.userHeader`). Who set a
 * message or a dispatch is recorded by what the request was (an account, no account, the gateway's own token), whatever the
 * header says, so that when it is due it acts for that person and for nobody else. A dispatch is fired for real, and starts
 * on the operator's board only for the operator.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
let paired: string;
const HEADER = "x-forwarded-user";
const PROXY_NAME = "sam@example.test";

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
  paired = await w.pairBrowser(h, "Kitchen tablet");
  h.context.config.gateway.userHeader = HEADER;
}, 90_000);
afterAll(async () => { await h?.close(); });

const sendAt = (): string => new Date(Date.now() + 3_600_000).toISOString();
const named = { [HEADER]: PROXY_NAME };
const recordedMessage = (id: string): unknown => h.db.prepare("SELECT user_id FROM scheduled_messages WHERE id = ?").pluck().get(id);

describe("a message set for later with the proxy's name on it", () => {
  const set = async (who: "paired" | "other" | "op" | "token") => {
    const body = { message: "later", sendAt: sendAt() };
    const url = `/api/sessions/${s.openChat}/scheduled-messages`;
    const reply = who === "paired" ? await h.request("POST", url, { cookie: paired, body, headers: named })
      : who === "token" ? await h.request("POST", url, { bearer: true, body, headers: named })
        : await h.request("POST", url, { cookie: (who === "op" ? s.op : s.other).cookie, body, headers: named });
    expect(reply.status, reply.text).toBe(201);
    return reply.body.scheduledMessage.id as string;
  };

  it("records the request's own person, never the forwarded name", async () => {
    expect(recordedMessage(await set("paired"))).toBe("no-account");
    expect(recordedMessage(await set("other"))).toBe(s.other.id);
    expect(recordedMessage(await set("op"))).toBe(s.op.id);
    // The gateway's own token is no one's account: it keeps no record, which is how it is read as its own.
    expect(recordedMessage(await set("token"))).toBeNull();
  });

  it("is sent as that person, so the paired browser's and the other owner's are refused into a chat that read the operator's board", async () => {
    const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
    const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
    const connection = () => ({ baseUrl: h.baseUrl, token: GATEWAY_TOKEN });
    const toPrivate = async (who: "paired" | "other" | "op") => {
      const body = { message: "later", sendAt: sendAt() };
      const url = `/api/sessions/${s.opChat}/scheduled-messages`;
      // The operator may read that chat, so only theirs is made there; the others' were made to a chat they could read, then it read more.
      if (who === "op") return (await h.request("POST", url, { cookie: s.op.cookie, body, headers: named })).body.scheduledMessage.id as string;
      const id = await set(who);
      h.db.prepare("UPDATE scheduled_messages SET target_session_id = ? WHERE id = ?").run(s.opChat, id);
      return id;
    };
    const [fromPaired, fromOther, fromOp] = [await toPrivate("paired"), await toPrivate("other"), await toPrivate("op")];
    h.db.prepare("UPDATE scheduled_messages SET send_at = ? WHERE id IN (?, ?, ?)").run(new Date(Date.now() - 1000).toISOString(), fromPaired, fromOther, fromOp);
    const refused = [await fireScheduledMessage(fromPaired, { connection }), await fireScheduledMessage(fromOther, { connection })];
    expect(refused.map((fired) => [fired?.sent, fired?.message.status])).toEqual([[false, "failed"], [false, "failed"]]);
    expect((await fireScheduledMessage(fromOp, { connection }))?.sent).toBe(true);
  });
});

describe("a dispatch set for later with the proxy's name on it", () => {
  const todoOn = async (department: string): Promise<string> => {
    const made = await w.asOwner(h, s.op, "POST", "/api/work-items", { title: "Heron-dispatch", department });
    expect(made.status, made.text).toBe(201);
    return made.body.workItem.id as string;
  };
  const arm = (id: string, who: "paired" | "op" | "token") => {
    const body = { at: new Date(Date.now() + 2 * 3_600_000).toISOString() };
    const url = `/api/work-items/${id}/dispatch`;
    if (who === "paired") return h.request("POST", url, { cookie: paired, body, headers: named });
    if (who === "token") return h.request("POST", url, { bearer: true, body, headers: named });
    return h.request("POST", url, { cookie: s.op.cookie, body, headers: named });
  };
  const recorded = (id: string): unknown => h.db.prepare("SELECT user_id FROM work_item_dispatch_schedules WHERE work_item_id = ?").pluck().get(id);

  it("is recorded as the request was, whatever the header says", async () => {
    const [byPaired, byOp, byToken] = [await todoOn("ops"), await todoOn("ops"), await todoOn("ops")];
    for (const [id, who] of [[byPaired, "paired"], [byOp, "op"], [byToken, "token"]] as const) {
      const reply = await arm(id, who);
      expect([who, reply.status, reply.text.slice(0, 120)]).toEqual([who, 200, reply.text.slice(0, 120)]);
    }
    expect([recorded(byPaired), recorded(byOp), recorded(byToken)]).toEqual(["no-account", s.op.id, null]);
  });

  it("fires as the person recorded: on the operator's own board it starts for the operator and the gateway's token, and for no one else", async () => {
    const { fireDueDispatchSchedules } = await import("../../gateway/dispatch-schedule-fire.js");
    const started: string[] = [];
    const start = (item: { id: string }) => { started.push(item.id); return { ok: true, status: 201, body: { workItemId: item.id, sessionId: "stub", status: "running", reused: false } } as never; };
    const asRecorded: Array<[string, string | null, boolean]> = [
      ["the operator", s.op.id, true], ["the gateway's token, which keeps no record", null, true],
      ["a browser with no account", "no-account", false], ["the other owner", s.other.id, false],
      ["a name a proxy forwarded, which is no account", PROXY_NAME, false],
    ];
    const todos = new Map<string, boolean>();
    for (const [, user, starts] of asRecorded) {
      const id = await todoOn(s.opBoard);
      h.db.prepare("INSERT INTO work_item_dispatch_schedules (work_item_id, armed_by, user_id, created_at) VALUES (?, 'operator', ?, ?)").run(id, user, new Date().toISOString());
      const { writeWorkItemStartAt } = await import("../../work-items/start-date.js");
      writeWorkItemStartAt(h.db, id, new Date(Date.now() - 60_000).toISOString());
      todos.set(id, starts);
    }
    const tally = fireDueDispatchSchedules(h.context, { now: new Date(), start: start as never });
    expect(tally).toMatchObject({ fired: 2, skipped: 3 });
    expect([...todos].filter(([, starts]) => starts).map(([id]) => id).sort()).toEqual(started.sort());
  });
});
