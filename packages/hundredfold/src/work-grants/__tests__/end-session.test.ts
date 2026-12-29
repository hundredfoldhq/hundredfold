import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../shared/types.js";

const stopLocal = vi.fn(async (_units: string[]) => {});
const stopRemote = vi.fn(async (_destination: string, _units: string[]) => true);

vi.mock("../session-scope.js", () => ({ stopSessionScopes: stopLocal }));
vi.mock("../../engines/remote-stage.js", () => ({ stopRemoteUnits: stopRemote }));

const { endSessionAllowance } = await import("../end-session.js");
const { remoteSessionPrelude, sessionLaunch, setSessionGrantsReader } = await import("../session-launch.js");

const session = { id: "1f2e3d4c-5b6a-7980-0000-000000000000", employee: null } as unknown as Session;
const UNIT = /^hundredfold-session-0a1b2c3d-1f2e3d4c-[0-9a-f]{8}\.scope$/;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const connect = (backend: "enforced" | "command" = "enforced") => setSessionGrantsReader(() => ({ gateway: "0a1b2c3d", backend, wrap: null }));
/** One engine start of the session on `host`: the unit its command line asks for. */
function start(host = "local"): string {
  const line = host === "local" ? sessionLaunch("/bin/sh", [], session.id).args.join(" ") : remoteSessionPrelude(host, session.id);
  return /hundredfold-session-[0-9a-f-]+\.scope/.exec(line)![0];
}
const stoppedHere = (): string[] => stopLocal.mock.calls.flatMap(([units]) => units);

afterEach(() => {
  setSessionGrantsReader(null);
  endSessionAllowance(session);
  vi.clearAllMocks();
});

describe.skipIf(process.platform === "win32")("ending a session's allowance", () => {
  it("does nothing for a session no start of which asked for a scope", async () => {
    connect("command");
    sessionLaunch("/bin/sh", [], session.id);
    endSessionAllowance(session);
    await settle();
    expect(stopLocal).not.toHaveBeenCalled();
    expect(stopRemote).not.toHaveBeenCalled();
  });

  it("stops exactly the units its starts asked for, once", async () => {
    connect();
    const units = [start(), start()];
    expect(units[0]).toMatch(UNIT);
    expect(units[1]).not.toBe(units[0]);
    endSessionAllowance(session);
    await settle();
    expect(stoppedHere()).toEqual(units);
    stopLocal.mockClear();
    endSessionAllowance(session);
    await settle();
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("does not name a start made after it", async () => {
    connect();
    const stopped = start();
    endSessionAllowance(session);
    const next = start();
    await settle();
    expect(stoppedHere()).toEqual([stopped]);
    expect(stoppedHere()).not.toContain(next);
  });

  it("stops them on the host each was started on, even after work grants were switched off", async () => {
    connect();
    const there = start("agent@build-box");
    setSessionGrantsReader(null);
    endSessionAllowance(session);
    await settle();
    expect(stopRemote).toHaveBeenCalledWith("agent@build-box", [there]);
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("asks a host it could not reach again at the next stop", async () => {
    connect();
    const there = start("agent@build-box");
    stopRemote.mockResolvedValueOnce(false);
    endSessionAllowance(session);
    await settle();
    endSessionAllowance(session);
    await settle();
    expect(stopRemote.mock.calls).toEqual([["agent@build-box", [there]], ["agent@build-box", [there]]]);
  });

  it("does not fail the stop when the host cannot be asked", async () => {
    connect();
    start();
    stopLocal.mockRejectedValueOnce(new Error("no bus"));
    expect(() => endSessionAllowance(session)).not.toThrow();
    await settle();
  });
});
