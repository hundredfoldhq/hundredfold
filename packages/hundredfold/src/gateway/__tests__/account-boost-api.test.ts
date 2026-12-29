import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import type { HundredfoldConfig } from "../../shared/types.js";

/**
 * `GET|PUT|DELETE /api/engine-limits/boost`: what the operator's control says and does. The boost is runtime state in a file of
 * its own, so the files the operator keeps (config, agents) are what they were before and after, and it is read from disk
 * each time, so a restarted gateway still has it.
 */

const SPARE_DIR = "/srv/operator/.claude-spare";
const HOUR = 3_600_000;
const CONFIG_FILE = path.join(home, "config.yaml");
const AGENT_FILE = path.join(home, "org", "route-worker.yaml");
const LIMITS_DIR = path.join(home, "tmp", "engine-limits");
const HEALTH_FILE = path.join(home, "tmp", "engine-health.json");
const BOOST_FILE = path.join(home, "state", "account-boost.json");

let spareKey: string;

const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const harnessConfig = context.getConfig;

function withSpare(): HundredfoldConfig {
  const base = JSON.parse(JSON.stringify(harnessConfig())) as HundredfoldConfig;
  (base.engines.claude as unknown as Record<string, unknown>).accounts = { spare: { configDir: SPARE_DIR } };
  return base;
}

/** One usage reading for an account: `percent` used in its 7d window, which resets `hours` from now. */
function reading(account: string, percent: number, hours: number): void {
  const file = account === "claude" ? "claude-usage-history.json" : `claude-usage-history.${encodeURIComponent(account)}.json`;
  fs.mkdirSync(LIMITS_DIR, { recursive: true });
  fs.writeFileSync(path.join(LIMITS_DIR, file), JSON.stringify([{ at: Date.now(), windows: [{ name: "7d", usedPercent: percent, resetsAt: Math.floor((Date.now() + hours * HOUR) / 1000) }] }]));
}

beforeAll(async () => {
  await startRouteHarness();
  spareKey = `claude:${(await import("../../shared/claude-profile.js")).claudeProfileFromDir(SPARE_DIR).key}`;
  (context as unknown as { getConfig: () => HundredfoldConfig }).getConfig = withSpare;
  fs.writeFileSync(CONFIG_FILE, "gateway:\n  port: 7799\nengines:\n  default: codex\n");
}, 60_000);
afterAll(stopRouteHarness);
beforeEach(() => {
  fs.rmSync(BOOST_FILE, { force: true });
  fs.rmSync(HEALTH_FILE, { force: true });
  fs.rmSync(LIMITS_DIR, { recursive: true, force: true });
  reading("claude", 20, 30);
  reading(spareKey, 35, 5);
});

describe("GET /api/engine-limits/boost", () => {
  it("lists the accounts a boost can name with their headroom and the reset of the window that limits them", async () => {
    const { status, body } = await call("GET", "/api/engine-limits/boost");
    expect(status).toBe(200);
    expect(body.boost).toBeNull();
    expect(body.accounts).toEqual([
      expect.objectContaining({ account: "claude", label: "claude", state: "fresh", headroomPercent: 80, window: "7d", usedPercent: 20 }),
      expect.objectContaining({ account: spareKey, label: "spare", state: "fresh", headroomPercent: 65, window: "7d", usedPercent: 35 }),
    ]);
    expect(Date.parse(body.accounts[1].resetsAt)).toBeGreaterThan(Date.now() + 4 * HOUR);
  });
});

describe("PUT /api/engine-limits/boost", () => {
  it("boosts an account until its reset by default, and says so", async () => {
    const { status, body } = await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    expect(status).toBe(200);
    expect(body.boost).toMatchObject({ account: spareKey, label: "spare", status: "on", endsAtSource: "reset", window: "7d" });
    expect(Math.abs(Date.parse(body.boost.endsAt) - (Date.now() + 5 * HOUR))).toBeLessThan(2 * 60_000);
    expect((await call("GET", "/api/engine-limits/boost")).body.boost).toMatchObject({ account: spareKey, status: "on" });
  });

  it("takes another end time, and replaces a boost that is on", async () => {
    await call("PUT", "/api/engine-limits/boost", { account: "claude" });
    const endsAt = new Date(Date.now() + 2 * HOUR).toISOString();
    const { body } = await call("PUT", "/api/engine-limits/boost", { account: spareKey, endsAt });
    expect(body.boost).toMatchObject({ account: spareKey, endsAt, endsAtSource: "custom" });
    expect(body.boost).not.toHaveProperty("window");
  });

  it.each([
    ["an account that is not declared", { account: "claude:deadbeef" }],
    ["no account", {}],
    ["an end in the past", { account: "claude", endsAt: new Date(Date.now() - HOUR).toISOString() }],
    ["an end that is not a date", { account: "claude", endsAt: "tomorrow-ish" }],
  ])("refuses %s", async (_what, payload) => {
    const { status, body } = await call("PUT", "/api/engine-limits/boost", payload);
    expect([status, typeof body.error]).toEqual([400, "string"]);
    expect(fs.existsSync(BOOST_FILE)).toBe(false);
  });

  it("asks for an end when no reset time is known", async () => {
    fs.rmSync(LIMITS_DIR, { recursive: true, force: true });
    const refused = await call("PUT", "/api/engine-limits/boost", { account: "claude" });
    expect([refused.status, refused.body.error]).toEqual([400, expect.stringContaining("give endsAt")]);
    const accepted = await call("PUT", "/api/engine-limits/boost", { account: "claude", endsAt: new Date(Date.now() + HOUR).toISOString() });
    expect(accepted.status).toBe(200);
  });

  it("refuses an account that is at its limit", async () => {
    fs.mkdirSync(path.dirname(HEALTH_FILE), { recursive: true });
    const until = new Date(Date.now() + HOUR).toISOString();
    fs.writeFileSync(HEALTH_FILE, JSON.stringify({ [spareKey]: { state: "exhausted", until, recheckAt: until } }));
    const { status, body } = await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    expect([status, body.error]).toEqual([409, expect.stringContaining("at its limit")]);
  });
});

describe("a boost that is on", () => {
  it("is paused while its account is at its limit, and counts down all the same", async () => {
    await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    const until = new Date(Date.now() + HOUR).toISOString();
    fs.mkdirSync(path.dirname(HEALTH_FILE), { recursive: true });
    fs.writeFileSync(HEALTH_FILE, JSON.stringify({ [spareKey]: { state: "exhausted", until, recheckAt: until } }));
    expect((await call("GET", "/api/engine-limits/boost")).body.boost).toMatchObject({ account: spareKey, status: "paused", pausedBecause: "limit" });
  });

  it("is gone once it has ended", async () => {
    fs.mkdirSync(path.dirname(BOOST_FILE), { recursive: true });
    fs.writeFileSync(BOOST_FILE, JSON.stringify({ account: "claude", startedAt: new Date(Date.now() - 2 * HOUR).toISOString(), endsAt: new Date(Date.now() - HOUR).toISOString(), endsAtSource: "reset", window: "7d" }));
    expect((await call("GET", "/api/engine-limits/boost")).body.boost).toBeNull();
  });

  it("survives a restart: a gateway that starts afresh reads it from its file", async () => {
    await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    vi.resetModules();
    const { accountBoostView } = await import("../../sessions/account-boost-view.js");
    expect(accountBoostView(withSpare()).boost).toMatchObject({ account: spareKey, status: "on" });
  });

  it("is turned off by DELETE, which is safe to repeat", async () => {
    await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    for (let attempt = 0; attempt < 2; attempt++) {
      const { status, body } = await call("DELETE", "/api/engine-limits/boost");
      expect([status, body.boost]).toEqual([200, null]);
    }
    expect(fs.existsSync(BOOST_FILE)).toBe(false);
  });
});

describe("the files the operator keeps", () => {
  it("are byte for byte what they were after a boost is set, replaced and cleared", async () => {
    const before = [CONFIG_FILE, AGENT_FILE].map(sha);
    await call("PUT", "/api/engine-limits/boost", { account: spareKey });
    await call("PUT", "/api/engine-limits/boost", { account: "claude" });
    expect([CONFIG_FILE, AGENT_FILE].map(sha)).toEqual(before);
    await call("DELETE", "/api/engine-limits/boost");
    expect([CONFIG_FILE, AGENT_FILE].map(sha)).toEqual(before);
    expect(fs.readdirSync(home).filter((name) => name.endsWith(".yaml"))).toEqual(["config.yaml"]);
  });
});
