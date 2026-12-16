import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-hours-"));

/**
 * The operator's calendar's own settings (its time zone, default schedule and work-hour schedules, which the agent tool
 * changes over these routes), once an account is confirmed as the operator's (call C78): the operator reads and writes
 * them, and another owner account, a session acting for it and a browser with no account neither read nor change them.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
let paired: string;
let sessionHeaders: Record<string, string>;
const WEEK = { mon: [["09:00", "17:00"]] };

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
  paired = await w.pairBrowser(h, "Kitchen tablet");
  const identity = await import("../../mcp/identity.js");
  const registry = await import("../../sessions/registry.js");
  const requesters = await import("../../calendar/privacy/requesters.js");
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never);
  requesters.recordRequester(h.db, session.id, requesters.startedRequester(s.other.id));
  sessionHeaders = {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
  expect((await w.asOwner(h, s.op, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
}, 90_000);
afterAll(async () => { await h?.close(); });

const WHO = ["other", "session", "paired"] as const;
const send = (who: "op" | (typeof WHO)[number], method: string, url: string, body?: unknown) => {
  if (who === "op") return w.asOwner(h, s.op, method, url, body);
  if (who === "other") return w.asOwner(h, s.other, method, url, body);
  if (who === "paired") return h.request(method, url, { cookie: paired, ...(body === undefined ? {} : { body }) });
  return h.request(method, url, { bearer: true, headers: sessionHeaders, ...(body === undefined ? {} : { body }) });
};
const zone = async (): Promise<unknown> => (await send("op", "GET", "/api/calendar/settings")).body.timeZone;
const ids = async (): Promise<string[]> => ((await send("op", "GET", "/api/calendar/settings")).body.schedules as Array<{ id: string }>).map((row) => row.id);

describe("the operator's zone and hours, once an account is confirmed", () => {
  it("are read and written by the operator", async () => {
    expect((await send("op", "PATCH", "/api/calendar/settings", { timeZone: "Asia/Tokyo" })).status).toBe(200);
    expect(await zone()).toBe("Asia/Tokyo");
    expect((await send("op", "PUT", "/api/calendar/schedules/mine", { name: "Mine", weekly: WEEK })).status).toBe(200);
    expect(await ids()).toContain("mine");
  });

  it("are not read by another owner, a session acting for it or a browser with no account", async () => {
    for (const who of WHO) {
      for (const url of ["/api/calendar/settings", "/api/calendar/settings?owner=%40operator"]) {
        const reply = await send(who, "GET", url);
        const names = JSON.stringify(reply.body ?? null);
        expect([who, url, names.includes("Asia/Tokyo"), names.includes("Mine")], `${who} ${url} ${reply.status}`).toEqual([who, url, false, false]);
      }
    }
  });

  it("are not changed by them, by the zone, the default schedule, a schedule's hours or removing one", async () => {
    for (const who of WHO) {
      const named = { owner: "@operator" };
      for (const [method, url, body] of [
        ["PATCH", "/api/calendar/settings", { ...named, timeZone: "Europe/Paris" }],
        ["PATCH", "/api/calendar/settings", { timeZone: "Europe/Paris" }],
        ["PUT", "/api/calendar/schedules/mine", { ...named, name: "Taken", weekly: WEEK }],
        ["PUT", "/api/calendar/schedules/theirs", { ...named, name: "Theirs", weekly: WEEK }],
        ["DELETE", "/api/calendar/schedules/mine", named],
      ] as const) {
        const reply = await send(who, method, url, body);
        // A refusal, or a write that went to the caller's own calendar and not the operator's: never the operator's.
        if (reply.status < 400) {
          expect(await zone(), `${who} ${method} ${url}`).toBe("Asia/Tokyo");
        }
        expect(reply.status === 200 && url.includes("/schedules/mine") && method !== "PUT", `${who} ${method} ${url}`).toBe(false);
      }
      expect(await zone(), who).toBe("Asia/Tokyo");
      expect((await ids()), who).toContain("mine");
      expect(await ids(), who).not.toContain("theirs");
    }
    const mine = (await send("op", "GET", "/api/calendar/settings")).body.schedules.find((row: { id: string }) => row.id === "mine");
    expect(mine.name).toBe("Mine");
  });
});
