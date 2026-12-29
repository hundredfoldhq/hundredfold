import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * operator alerts used to be dropped at debug level whenever
 * `notifications.channel` was unset — on the instance that lost six hours of
 * cron to a silent auth outage, with a Telegram connector up the whole time.
 * The channel now resolves through the fallbacks, a dropped alert is a
 * warning, and a caller can learn that its alert actually landed.
 */

const hoisted = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("../callback-connection.js", () => ({
  internalGatewayConnection: () => ({ baseUrl: "http://gateway.test", token: "tok" }),
  internalGatewayHeaders: () => ({ "Content-Type": "application/json" }),
}));
vi.mock("../../shared/config.js", () => ({ loadConfig: vi.fn(() => hoisted.config) }));
vi.mock("../../shared/logger.js", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { logger } from "../../shared/logger.js";
import { notifyOperatorChannel } from "../callbacks.js";

const originalFetch = globalThis.fetch;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  hoisted.config = {};
  vi.mocked(logger.warn).mockClear();
});
afterEach(() => { globalThis.fetch = originalFetch; });

describe("notifyOperatorChannel", () => {
  it("sends to the resolved fallback channel and confirms delivery", async () => {
    hoisted.config = { connectors: { telegram: { botToken: "t", allowFrom: [700000001] } } };
    const fetchSpy = vi.fn(async () => ({ ok: true }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const onSent = vi.fn();

    notifyOperatorChannel("🔐 something broke", onSent);
    await flush();

    expect(fetchSpy).toHaveBeenCalledWith("http://gateway.test/api/connectors/telegram/send", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ channel: "700000001", text: "🔐 something broke" }),
    }));
    expect(onSent).toHaveBeenCalledExactlyOnceWith(true);
  });

  // review: a caller holding a one-shot marker — "this outage has been
  // announced", "this expiry has had its warning" — needs the false as much as
  // the true, or the marker is burnt on an alert nobody received.
  it("warns, names the fix, and reports the drop when no channel resolves", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const onResult = vi.fn();

    notifyOperatorChannel("🔐 something broke\nsecond line", onResult);
    await flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledExactlyOnceWith(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("set notifications.connector/channel"));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("alert dropped: 🔐 something broke"));
  });

  it.each([
    ["by what it is about", "block start of LON-12", "alert dropped: block start of LON-12"],
    ["as one, when nobody says what it is about", undefined, "alert dropped: a calendar message"],
  ])("names a dropped calendar message %s, and never by its words", async (_how, about, logged) => {
    notifyOperatorChannel("Starting at 10:00: walrus surgery\nwalrus", undefined, "calendar", about);
    await flush();

    const lines = vi.mocked(logger.warn).mock.calls.join("\n");
    expect(lines).toContain(logged);
    expect(lines).not.toContain("walrus");
  });

  it("reports a send the connector refused as not delivered", async () => {
    hoisted.config = { notifications: { connector: "telegram", channel: "1" } };
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 502 })) as unknown as typeof fetch;
    const onResult = vi.fn();

    notifyOperatorChannel("x", onResult);
    await flush();

    expect(onResult).toHaveBeenCalledExactlyOnceWith(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("connector notification failed (502)"));
  });

  it("reports a transport failure as not delivered", async () => {
    hoisted.config = { notifications: { connector: "telegram", channel: "1" } };
    globalThis.fetch = vi.fn(async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    const onResult = vi.fn();

    notifyOperatorChannel("x", onResult);
    await flush();

    expect(onResult).toHaveBeenCalledExactlyOnceWith(false);
  });

  describe("notifications.events", () => {
    const config = { notifications: { connector: "telegram", channel: "1", events: { fallback: false } } };

    it("sends nothing for a category that is off, and reports it as handled so a one-shot marker stays set", async () => {
      hoisted.config = config;
      const fetchSpy = vi.fn(async () => ({ ok: true }));
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      const onResult = vi.fn();

      notifyOperatorChannel("switching", onResult, "fallback");
      await flush();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(onResult).toHaveBeenCalledExactlyOnceWith(true);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("still sends the other categories, and an alert with no category", async () => {
      hoisted.config = config;
      const fetchSpy = vi.fn(async () => ({ ok: true }));
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      notifyOperatorChannel("paused", undefined, "paused");
      notifyOperatorChannel("no category");
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("sends every category when the map is unset", async () => {
      hoisted.config = { notifications: { connector: "telegram", channel: "1" } };
      const fetchSpy = vi.fn(async () => ({ ok: true }));
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      notifyOperatorChannel("switching", undefined, "fallback");
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });
});
