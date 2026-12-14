import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { busyError, caught, damagedDatabase } from "./registry-fault-fixtures.js";

const notify = vi.hoisted(() => vi.fn<(message: string, onResult?: (sent: boolean) => void, event?: string) => void>());
vi.mock("../../sessions/operator-notification.js", () => ({ notifyOperatorChannel: notify }));

const {
  REGISTRY_ALERT_RETRY_MS, REGISTRY_ALERT_WINDOW_MS, __resetRegistryFaultForTest,
  isDatabaseCorruptionError, registryFaultState, registryStatus, reportRegistryFault,
} = await import("../registry-fault.js");
const { logger } = await import("../logger.js");

const notADatabase = caught(() => damagedDatabase("header").prepare("SELECT * FROM sessions").all());
const malformed = caught(() => damagedDatabase("page").prepare("SELECT * FROM sessions").all());

beforeEach(() => {
  __resetRegistryFaultForTest();
  notify.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("isDatabaseCorruptionError", () => {
  it("matches what better-sqlite3 throws for a damaged file", () => {
    expect((notADatabase as { code: string }).code).toBe("SQLITE_NOTADB");
    expect((malformed as { code: string }).code).toMatch(/^SQLITE_CORRUPT/);
    expect(isDatabaseCorruptionError(notADatabase)).toBe(true);
    expect(isDatabaseCorruptionError(malformed)).toBe(true);
    expect(isDatabaseCorruptionError({ code: "SQLITE_CORRUPT_INDEX", message: "x" })).toBe(true);
  });

  it("leaves a desynced search index alone: rebuilding the index repairs it, a restart does not", () => {
    expect(isDatabaseCorruptionError({ code: "SQLITE_CORRUPT_VTAB", message: "database disk image is malformed" })).toBe(false);
  });

  it("falls back to the message only when there is no code", () => {
    expect(isDatabaseCorruptionError(new Error("lookup failed: file is not a database"))).toBe(true);
    expect(isDatabaseCorruptionError(new Error("database disk image is malformed"))).toBe(true);
    expect(isDatabaseCorruptionError({ code: "ENOENT", message: "file is not a database" })).toBe(false);
  });

  it("leaves a working database's refusals alone", () => {
    expect((busyError() as { code: string }).code).toBe("SQLITE_BUSY");
    expect(isDatabaseCorruptionError(busyError())).toBe(false);
    for (const code of ["SQLITE_LOCKED", "SQLITE_READONLY", "SQLITE_FULL", "SQLITE_IOERR"]) {
      expect(isDatabaseCorruptionError({ code, message: "database is locked" })).toBe(false);
    }
    expect(isDatabaseCorruptionError("file is not a database")).toBe(false);
    expect(isDatabaseCorruptionError(undefined)).toBe(false);
  });
});

describe("reportRegistryFault", () => {
  it("ignores every other error", () => {
    expect(reportRegistryFault(busyError(), "here")).toBe(false);
    expect(registryFaultState()).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("logs once with the runbook and alerts once per window", () => {
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    reportRegistryFault(notADatabase, "first place");
    vi.advanceTimersByTime(REGISTRY_ALERT_WINDOW_MS - 1);
    reportRegistryFault(notADatabase, "second place");

    expect(notify).toHaveBeenCalledOnce();
    const [message, , event] = notify.mock.calls[0]!;
    expect(event).toBe("registryFault");
    expect(message).toContain("SQLITE_NOTADB: file is not a database");
    expect(message).toContain("SIGKILL");
    expect(message).toContain("Recovering a corrupted registry");
    expect(logged).toHaveBeenCalledOnce();
    expect(logged.mock.calls[0]![0]).toContain("first place");
    expect(logged.mock.calls[0]![0]).toContain("docs/remote-execution.md");
    expect(registryFaultState()).toMatchObject({
      since: "2030-01-01T00:00:00.000Z", lastSeen: "2030-01-01T00:29:59.999Z", count: 2,
    });

    vi.advanceTimersByTime(1);
    reportRegistryFault(notADatabase, "third place");
    expect(notify).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledOnce();
  });

  it("tries again soon when the alert did not reach the operator", () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    notify.mockImplementation((_message, onResult) => onResult?.(false));
    reportRegistryFault(notADatabase, "here");
    vi.advanceTimersByTime(REGISTRY_ALERT_RETRY_MS - 1);
    reportRegistryFault(notADatabase, "here");
    expect(notify).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    reportRegistryFault(notADatabase, "here");
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("keeps wrapper text, and any path in it, out of the recorded message", () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    reportRegistryFault(new Error("open /srv/data/registry.db: file is not a database"), "here");
    expect(registryFaultState()!.message).toBe("file is not a database");
  });
});

describe("registryStatus", () => {
  it("is ok while nothing has failed", () => {
    expect(registryStatus(() => 3)).toEqual({ status: "ok", database: { status: "ok" }, sessions: 3 });
  });

  it("reports the fault it hits itself, then stops querying", () => {
    vi.spyOn(logger, "error").mockImplementation(() => {});
    const read = vi.fn((): number => { throw notADatabase; });
    const degraded = {
      status: "degraded",
      database: {
        status: "fault", error: "SQLITE_NOTADB: file is not a database",
        since: "2030-01-01T00:00:00.000Z", lastSeen: "2030-01-01T00:00:00.000Z", count: 1,
      },
    };
    expect(registryStatus(read)).toEqual(degraded);
    expect(registryStatus(read)).toEqual(degraded);
    expect(read).toHaveBeenCalledOnce();
  });

  it("does not swallow an error that is not corruption", () => {
    const busy = busyError();
    expect(() => registryStatus(() => { throw busy; })).toThrow("database is locked");
  });
});
