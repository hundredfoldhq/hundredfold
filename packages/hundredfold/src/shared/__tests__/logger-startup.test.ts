import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-logger-startup-"));
process.env.HUNDREDFOLD_HOME = home;

const { closeLogger, configureLogger, logger, logStartFailure, writeLogSynchronously } = await import("../logger.js");
const logFile = path.join(home, "logs", "gateway.log");

const LIMIT = 25 * 1024 * 1024;

/** A log already at its limit, sparse so that it costs nothing. */
function fillLog(): void {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, "an earlier run\n");
  fs.truncateSync(logFile, LIMIT);
  fs.rmSync(`${logFile}.1`, { force: true });
}

afterEach(async () => {
  vi.restoreAllMocks();
  writeLogSynchronously(false);
  await closeLogger();
});

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("logging while a gateway starts", () => {
  it("writes why a start failed before any logger is configured", () => {
    logStartFailure("Daemon failed to start: no such config");

    expect(fs.readFileSync(logFile, "utf-8")).toMatch(/\[ERROR\] Daemon failed to start: no such config\n$/);
  });

  it("has each line on disk before the next statement runs", () => {
    configureLogger({ level: "info", stdout: false, file: true });
    writeLogSynchronously(true);

    logger.info("first step of the start");

    expect(fs.readFileSync(logFile, "utf-8")).toContain("first step of the start");
  });

  // A start that is retried and never succeeds is never out of this mode.
  it("keeps the log to its limit, and loses no line to the file it starts", async () => {
    fillLog();
    configureLogger({ level: "info", stdout: false, file: true });
    writeLogSynchronously(true);

    logger.info("over the limit");
    logger.info("and one more");
    await closeLogger();

    expect(fs.statSync(`${logFile}.1`).size).toBe(LIMIT);
    expect(fs.readFileSync(logFile, "utf-8")).toMatch(/^\S+ \[INFO\] over the limit\n\S+ \[INFO\] and one more\n$/);
  });

  it("keeps the log to its limit when all a start writes is why it failed", () => {
    fillLog();

    logStartFailure("no such config");

    expect(fs.statSync(`${logFile}.1`).size).toBe(LIMIT);
    expect(fs.readFileSync(logFile, "utf-8")).toMatch(/^\S+ \[ERROR\] no such config\n$/);
  });

  it("empties a log at its limit that cannot be renamed", () => {
    fillLog();
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("EPERM"); });

    logStartFailure("no such config");

    expect(fs.readFileSync(logFile, "utf-8")).toMatch(/^\S+ \[ERROR\] no such config\n$/);
  });
});
