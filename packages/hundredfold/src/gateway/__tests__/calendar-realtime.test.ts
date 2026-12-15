import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "../../accounts/__tests__/board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-calendar-realtime-"));

/** contracts/calendar-api.md, "Realtime": one frame per committed change set, only to those who read that calendar. */

class FakeSocket {
  readyState = 1;
  frames: any[] = [];
  send(data: string) { this.frames.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

let h: BoardHarness;
let mia: Member;
let sam: Member;
let changes: typeof import("../../calendar/changes.js");
let realtime: typeof import("../calendar-realtime.js");
let feed: typeof import("../../calendar/privacy/feed.js");
let enabled = true;
let stop: () => void;
let syncBrought: (owner: string) => void = () => {};
let synced: (owner: string) => void = () => {};
let runTold: (owner: string) => void = () => {};

beforeAll(async () => {
  h = await (await import("../../accounts/__tests__/board-harness.js")).startBoardHarness({ calendar: { enabled: true } });
  changes = await import("../../calendar/changes.js");
  realtime = await import("../calendar-realtime.js");
  feed = await import("../../calendar/privacy/feed.js");
  mia = await h.join("mia@example.test", "viewer", "ops", "Mia");
  sam = await h.join("sam@example.test", "viewer", "ops", "Sam");
  stop = realtime.startCalendarRealtime((event, payload) => {
    h.broadcasts.push({ event, payload });
    h.rt.memberSockets.publish(event, payload);
  }, () => enabled, {
    onExternalChanges: (listener) => { syncBrought = (owner) => listener(owner, { raw: "google", kind: "system" }); return () => { syncBrought = () => {}; }; },
    onSynced: (listener) => { synced = listener; return () => { synced = () => {}; }; },
  }, { onRuns: (listener) => { runTold = listener; return () => { runTold = () => {}; }; } });
}, 60_000);
afterAll(async () => {
  stop();
  await h.close();
});

beforeEach(() => {
  enabled = true;
  h.broadcasts.length = 0;
});

const author = { actor: "@operator", source: "api" as const };
const write = (owner: string, ...entities: Array<"block" | "busy" | "config">) => changes.commitChangeSet(h.db, owner, author, (set) => {
  entities.forEach((entity, index) => set.record(entity, `${entity}-${index}`, null, { title: "zebrafish" }));
});

describe("the calendar's company:changed", () => {
  it("is sent once for a change set, however many rows it wrote, naming nothing on the calendar", () => {
    write("@operator", "block", "block", "block");
    write("@operator", "block", "busy");
    expect(h.broadcasts).toEqual([
      { event: "company:changed", payload: { entity: "calendar", owner: "@operator", kind: "block" } },
      { event: "company:changed", payload: { entity: "calendar", owner: "@operator", kind: "mixed" } },
    ]);
  });

  it("is sent for a change to the config file like any other", () => {
    write("@operator", "config");
    expect(h.broadcasts.map((broadcast) => broadcast.payload)).toEqual([{ entity: "calendar", owner: "@operator", kind: "config" }]);
  });

  it("is sent when a sync brings changes in from Google, which writes no change set", () => {
    syncBrought(`user:${mia.userId}`);
    enabled = false;
    syncBrought("@operator");
    expect(h.broadcasts.map((broadcast) => broadcast.payload)).toEqual([{ entity: "calendar", owner: `user:${mia.userId}`, kind: "external" }]);
  });

  it("is sent when a run or a sync reads differently, though nothing on the calendar changed, to its owner alone", () => {
    const [own, other] = [new FakeSocket(), new FakeSocket()];
    h.rt.memberSockets.add(own, mia.sessionId);
    h.rt.memberSockets.add(other, sam.sessionId);
    runTold(`user:${mia.userId}`);
    synced(`user:${mia.userId}`);
    expect(own.frames.map((frame) => frame.payload)).toEqual([
      { entity: "calendar", owner: `user:${mia.userId}`, kind: "run" }, { entity: "calendar", owner: `user:${mia.userId}`, kind: "sync" },
    ]);
    runTold("@operator");
    synced("@operator");
    expect(own.frames).toHaveLength(2);
    expect(other.frames).toEqual([]);
    h.rt.memberSockets.remove(own);
    h.rt.memberSockets.remove(other);
    h.broadcasts.length = 0;
    enabled = false;
    runTold("@operator");
    synced("@operator");
    expect(h.broadcasts).toEqual([]);
  });

  it("is not sent for a set that wrote nothing, or with the calendar off", () => {
    write("@operator");
    enabled = false;
    write("@operator", "block");
    expect(h.broadcasts).toEqual([]);
  });

  it("reaches the member sockets of the calendar's owner and no other", () => {
    const [own, other] = [new FakeSocket(), new FakeSocket()];
    h.rt.memberSockets.add(own, mia.sessionId);
    h.rt.memberSockets.add(other, sam.sessionId);
    write(`user:${mia.userId}`, "block");
    write("@operator", "block");
    expect(own.frames).toEqual([{ event: "company:changed", payload: { entity: "calendar", owner: `user:${mia.userId}`, kind: "block" }, ts: expect.any(Number) }]);
    expect(other.frames).toEqual([]);
    h.rt.memberSockets.remove(own);
    h.rt.memberSockets.remove(other);
  });

  it("sends a sync's external frame to the calendar's owner and no other socket", () => {
    const [own, other] = [new FakeSocket(), new FakeSocket()];
    h.rt.memberSockets.add(own, mia.sessionId);
    h.rt.memberSockets.add(other, sam.sessionId);
    syncBrought(`user:${mia.userId}`);
    syncBrought("@operator");
    expect(own.frames).toEqual([{ event: "company:changed", payload: { entity: "calendar", owner: `user:${mia.userId}`, kind: "external" }, ts: expect.any(Number) }]);
    expect(other.frames).toEqual([]);
    h.rt.memberSockets.remove(own);
    h.rt.memberSockets.remove(other);
    const operatorHears = (owner: string) => feed.operatorMessages(() => h.db, "company:changed", { entity: "calendar", owner, kind: "external" })(
      () => ({ kind: "person", slots: ["@operator"] })) !== null;
    expect([operatorHears("@operator"), operatorHears(`user:${mia.userId}`)]).toEqual([true, false]);
  });

  it("reaches an operator socket only for a calendar its person may read", () => {
    const person = (...slots: string[]) => () => ({ kind: "person" as const, slots });
    const sentTo = (owner: string) => {
      const message = feed.operatorMessages(() => h.db, "company:changed", { entity: "calendar", owner, kind: "block" });
      return {
        operator: message(person("@operator")) !== null,
        member: message(person(`user:${mia.userId}`)) !== null,
        nobody: message(() => ({ kind: "nobody" })) !== null,
        unread: message(undefined) !== null,
      };
    };
    expect(sentTo("@operator")).toEqual({ operator: true, member: false, nobody: false, unread: false });
    expect(sentTo(`user:${mia.userId}`)).toEqual({ operator: false, member: true, nobody: false, unread: false });
  });
});

describe("a calendar notice (FR-037)", () => {
  const notice = { kind: "block_start", title: "Starting at 10:00: Write the report", body: "until 11:00", key: "LON-1|2027-01-04T10:00:00.000Z", at: "2027-01-04T10:00:00.000Z" };

  it("reaches the member sockets of the calendar's owner with its text, and no other member's", () => {
    const [own, other] = [new FakeSocket(), new FakeSocket()];
    h.rt.memberSockets.add(own, mia.sessionId);
    h.rt.memberSockets.add(other, sam.sessionId);
    h.rt.memberSockets.publish("company:changed", { entity: "calendar", owner: `user:${mia.userId}`, kind: "notice", notice: { ...notice, extra: "left out" } });
    expect(own.frames).toEqual([{ event: "company:changed", payload: { entity: "calendar", owner: `user:${mia.userId}`, kind: "notice", notice }, ts: expect.any(Number) }]);
    expect(other.frames).toEqual([]);
    h.rt.memberSockets.remove(own);
    h.rt.memberSockets.remove(other);
  });

  it("is dropped by a member's socket when it is not a whole notice", () => {
    const own = new FakeSocket();
    h.rt.memberSockets.add(own, mia.sessionId);
    h.rt.memberSockets.publish("company:changed", { entity: "calendar", owner: `user:${mia.userId}`, kind: "notice", notice: { title: "half" } });
    h.rt.memberSockets.publish("company:changed", { entity: "calendar", owner: `user:${mia.userId}`, kind: "notice" });
    expect(own.frames).toEqual([]);
    h.rt.memberSockets.remove(own);
  });

  it("reaches an operator socket only for the calendar its person holds", () => {
    const frame = { entity: "calendar", owner: "@operator", kind: "notice", notice };
    const hears = (...slots: string[]) => feed.operatorMessages(() => h.db, "company:changed", frame)(() => ({ kind: "person", slots })) !== null;
    expect([hears("@operator"), hears(`user:${mia.userId}`)]).toEqual([true, false]);
  });
});
