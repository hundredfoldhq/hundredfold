import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-logger-startup-"));
process.env.HUNDREDFOLD_HOME = home;

const { closeLogger, configureLogger, logger, logStartFailure, writeLogSynchronously } = await import("../logger.js");
const logFile = path.join(home, "logs", "gateway.log");

afterAll(async () => {
  writeLogSynchronously(false);
  await closeLogger();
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
});
