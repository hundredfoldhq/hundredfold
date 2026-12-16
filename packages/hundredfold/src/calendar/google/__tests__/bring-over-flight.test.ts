import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, expectStatus, freshGoogle, holdFirst, OWNER, PRIMARY, startSync, stopSync, WORK, type SyncHarness } from "./sync-harness.js";
import { context } from "../../../gateway/__tests__/todo-route-harness.js";
import { addAccounts, emptyRig, slot, type Rig } from "../../__tests__/bring-over-harness.js";
import { busy, turnOnOwn } from "../../__tests__/bring-over-fixtures.js";
import { readTokens } from "../token-files.js";

/**
 * Bring over while Google is being synced (call C80, call 7): a sync that started before the move writes nothing for the
 * calendar it moved away from, and the connection that moved is whole.
 */

vi.mock("../../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../../template", import.meta.url)),
}));

let h: SyncHarness;
let rig: Rig;
let ana: string;

beforeAll(async () => {
  h = await startSync();
  rig = await addAccounts({ db: h.db, context });
  ana = slot(rig.ana);
}, 60_000);
afterAll(stopSync);
beforeEach(async () => {
  await freshGoogle();
  emptyRig(rig);
  // `freshGoogle` clears the boards too.
  (await import("../../../gateway/private-boards.js")).ownerPersonalBoard({ getConfig: context.getConfig }, "@operator");
  // `freshGoogle` connected `@operator`, and the connection is handed to the own-name calendar for the test.
  h.db.prepare("DELETE FROM calendar_connections").run();
  await expectStatus(call("POST", "/api/calendar/google/disconnect", { deleteCalendar: false }), 200).catch(() => undefined);
});

const count = (table: string, owner: string): number => h.db.prepare(`SELECT COUNT(*) FROM ${table} WHERE owner = ?`).pluck().get(owner) as number;

/** Connect `owner` by the ordinary way, as its own calendar's Google account, with an event read. */
async function connectOwner(owner: string): Promise<void> {
  const { saveConnection } = await import("../connections.js");
  const { writeTokens } = await import("../token-files.js");
  saveConnection(h.db, owner, PRIMARY);
  writeTokens(rig.home, owner, { refreshToken: "SECRET-refresh", accessToken: "SECRET-access", expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  h.google.userAdds(WORK, "m1", { summary: "Call", start: { dateTime: "2027-01-04T10:00:00.000Z" }, end: { dateTime: "2027-01-04T11:00:00.000Z" }, organizer: { self: true } });
  h.db.prepare("UPDATE calendar_connections SET read_calendars = ? WHERE owner = ?").run(JSON.stringify([{ id: WORK, name: "Work" }]), owner);
}

async function press(): Promise<void> {
  const seen = await expectStatus(rig.press({ preview: true }), 200);
  await expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
}

describe("a sync under way on the calendar that moves its connection away", () => {
  it("writes nothing for it afterwards, and the connection that moved is whole", async () => {
    turnOnOwn(rig);
    await connectOwner(ana);
    busy(rig, ana);
    const held = holdFirst((sent) => sent.url.pathname.endsWith("/calendarList"));
    const running = h.services().sync.sync(ana);
    await held.reached;
    await press();
    held.release();
    await running;
    for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
      expect(count(table, ana), table).toBe(0);
    }
    expect(h.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual(["@operator"]);
    expect(readTokens(rig.home, "@operator")).toMatchObject({ refreshToken: "SECRET-refresh" });
    expect(readTokens(rig.home, ana)).toBeUndefined();
    // And the next sync, as `@operator`, is an ordinary one.
    await h.services().sync.sync(OWNER);
    expect(count("calendar_connections", OWNER)).toBe(1);
  });
});

describe("a sync under way on the calendar that is disconnected for the Operator's", () => {
  it("writes nothing for it afterwards either", async () => {
    turnOnOwn(rig);
    await connectOwner(ana);
    await connectOwner(OWNER);
    busy(rig, ana);
    const before = [count("calendar_external_events", OWNER), count("calendar_google_events", OWNER)];
    const held = holdFirst((sent) => sent.url.pathname.endsWith("/calendarList"));
    const running = h.services().sync.sync(ana);
    await held.reached;
    await press();
    held.release();
    await running;
    for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
      expect(count(table, ana), table).toBe(0);
    }
    expect(h.db.prepare("SELECT owner FROM calendar_connections").pluck().all()).toEqual(["@operator"]);
    expect([count("calendar_external_events", OWNER), count("calendar_google_events", OWNER)]).toEqual(before);
    expect(readTokens(rig.home, ana)).toBeUndefined();
  });
});

