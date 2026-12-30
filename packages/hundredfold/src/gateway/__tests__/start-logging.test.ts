import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hf-start-logging-"));
vi.stubEnv("HUNDREDFOLD_HOME", home);
const startGateway = vi.hoisted(() => vi.fn());
vi.mock("../server.js", () => ({ startGateway }));
vi.mock("../launch-record.js", () => ({ recordLaunch: vi.fn(), launchUnderway: vi.fn() }));
vi.mock("../../migrations/sync-on-boot.js", () => ({ syncShippedSkills: vi.fn() }));

const { startForeground } = await import("../lifecycle.js");
const { closeLogger, configureLogger, logger } = await import("../../shared/logger.js");
const readLog = () => fs.readFileSync(path.join(home, "logs", "gateway.log"), "utf-8");

/** Whether a line logged now is on disk before the next statement. */
function logsSynchronously(): boolean {
  const append = vi.spyOn(fs, "appendFileSync");
  logger.info("a line");
  const appended = append.mock.calls.length > 0;
  append.mockRestore();
  return appended;
}

const stopHandlers = (["SIGINT", "SIGTERM"] as const).map((signal) => ({ signal, before: process.listeners(signal) }));

afterEach(async () => {
  for (const { signal, before } of stopHandlers) {
    for (const listener of process.listeners(signal)) if (!before.includes(listener)) process.removeListener(signal, listener);
  }
  await closeLogger();
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it.each(["starts", "fails to start"])("logs synchronously only until the gateway %s", async (ending) => {
  let during = false;
  startGateway.mockImplementation(async () => {
    configureLogger({ level: "info", stdout: false, file: true });
    during = logsSynchronously();
    if (ending !== "starts") throw new Error("stop here");
    return async () => {};
  });

  await startForeground({} as never).catch(() => {});

  expect(during).toBe(true);
  expect(logsSynchronously()).toBe(false);
  logger.info("written by the stream");
  await closeLogger();
  expect(readLog()).toContain("written by the stream");
});
