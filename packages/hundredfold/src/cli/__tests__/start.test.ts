import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-start-test-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

const childProcess = vi.hoisted(() => ({
  child: { on: vi.fn(), unref: vi.fn() },
  spawn: vi.fn(),
}));
childProcess.spawn.mockImplementation(() => childProcess.child);

const lifecycle = vi.hoisted(() => ({
  assertPortTakeoverAllowed: vi.fn(),
  getStatus: vi.fn(() => ({ running: true, pid: 123 })),
  restartDetached: vi.fn(),
  startForeground: vi.fn(),
  startDaemon: vi.fn(),
  waitForPortListening: vi.fn(async () => false),
}));
const launch = vi.hoisted(() => ({ launchUnderway: vi.fn(() => false) }));
const restartRequest = vi.hoisted(() => ({
  requestRestartFromGateway: vi.fn(async () => true),
}));

vi.mock("../../gateway/lifecycle.js", () => lifecycle);
vi.mock("../../gateway/launch-record.js", () => launch);
vi.mock("node:child_process", () => ({ spawn: childProcess.spawn }));
vi.mock("../restart-request.js", () => restartRequest);
vi.mock("../../shared/config.js", () => ({
  loadConfig: () => ({ gateway: { host: "127.0.0.1", port: 21877, authRequired: true }, engines: { default: "claude" } }),
}));
vi.mock("../../shared/version.js", () => ({
  compareSemver: () => 0,
  getPackageVersion: () => "1.0.0",
  getInstanceVersion: () => "1.0.0",
  isStrictSemver: (value: string) => /^\d+\.\d+\.\d+$/.test(value),
}));

const { runStart } = await import("../start.js");
const { consumeLocalBootstrapGrant } = await import("../../gateway/auth.js");

beforeEach(() => {
  vi.clearAllMocks();
  fs.mkdirSync(tmpHome, { recursive: true });
});

afterAll(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe("runStart", () => {
  it("asks the running gateway to own the restart when one is already running", async () => {
    await runStart({ daemon: false });

    expect(restartRequest.requestRestartFromGateway).toHaveBeenCalledTimes(1);
    expect(restartRequest.requestRestartFromGateway).toHaveBeenCalledWith(fetch, { port: 21877 });
    expect(lifecycle.getStatus).toHaveBeenCalledWith(21877);
    expect(lifecycle.restartDetached).not.toHaveBeenCalled();
    expect(lifecycle.startForeground).not.toHaveBeenCalled();
    expect(lifecycle.startDaemon).not.toHaveBeenCalled();
  });

  it("falls back to the detached restart helper when the gateway request fails", async () => {
    restartRequest.requestRestartFromGateway.mockResolvedValueOnce(false);

    await runStart({ daemon: false });

    expect(lifecycle.restartDetached).toHaveBeenCalledTimes(1);
  });

  it("passes --take-port to the detached restart helper when explicitly requested", async () => {
    restartRequest.requestRestartFromGateway.mockResolvedValueOnce(false);

    await runStart({ daemon: false, takePort: true });

    expect(lifecycle.restartDetached).toHaveBeenCalledWith({ takePort: true, port: 21877 });
  });

  it("checks status and asks for the restart on the port --port names, not the configured one", async () => {
    restartRequest.requestRestartFromGateway.mockResolvedValueOnce(false);

    await runStart({ daemon: true, port: 21901 });

    expect(lifecycle.assertPortTakeoverAllowed).toHaveBeenCalledWith(21901, { takePort: undefined });
    expect(lifecycle.getStatus).toHaveBeenCalledWith(21901);
    expect(restartRequest.requestRestartFromGateway).toHaveBeenCalledWith(fetch, { port: 21901 });
    expect(lifecycle.restartDetached).toHaveBeenCalledWith({ takePort: undefined, port: 21901 });
  });

  it("with --if-stopped leaves a running or starting gateway alone", async () => {
    lifecycle.waitForPortListening.mockResolvedValueOnce(true);
    await runStart({ ifStopped: true });
    launch.launchUnderway.mockReturnValueOnce(true);
    await runStart({ ifStopped: true });

    expect(restartRequest.requestRestartFromGateway).not.toHaveBeenCalled();
    expect(lifecycle.restartDetached).not.toHaveBeenCalled();
    expect(lifecycle.startDaemon).not.toHaveBeenCalled();
  });

  it("with --if-stopped starts a daemon that gives way too, whatever process id the PID file names", async () => {
    await runStart({ ifStopped: true });

    expect(lifecycle.startDaemon).toHaveBeenCalledWith(expect.anything(), { ifStopped: true });
    expect(lifecycle.restartDetached).not.toHaveBeenCalled();
  });

  it("opens an auth-required local dashboard with a valid one-time bootstrap grant", async () => {
    lifecycle.getStatus.mockReturnValueOnce({ running: false, pid: 0 });
    lifecycle.startForeground.mockResolvedValueOnce(undefined);
    const originalTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.useFakeTimers();

    try {
      await runStart({ daemon: false });
      await vi.advanceTimersByTimeAsync(1_200);

      expect(childProcess.spawn).toHaveBeenCalledTimes(1);
      const args = childProcess.spawn.mock.calls[0][1] as string[];
      const launched = new URL(args.at(-1)!);
      const grant = new URLSearchParams(launched.hash.slice(1)).get("hundredfold-bootstrap");
      expect(grant).toBeTruthy();
      expect(consumeLocalBootstrapGrant(grant)).toBe(true);
      expect(consumeLocalBootstrapGrant(grant)).toBe(false);
    } finally {
      vi.useRealTimers();
      if (originalTty) Object.defineProperty(process.stdout, "isTTY", originalTty);
      else Reflect.deleteProperty(process.stdout, "isTTY");
    }
  });
});
