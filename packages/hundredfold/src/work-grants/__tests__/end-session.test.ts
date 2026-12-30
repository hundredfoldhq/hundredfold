import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { Session } from "../../shared/types.js";

type Answer = (question: string, units: string[]) => string[];
/** Every named unit is there, and is ended when asked. */
const obeys: Answer = (_question, units) => units;
const local = vi.fn(async (question: string, units: string[]): Promise<string[]> => obeys(question, units));
const remote = vi.fn(async (_destination: string, question: string, units: string[]): Promise<string[] | null> => obeys(question, units));

vi.mock("../session-scope.js", () => ({ askLocalUnits: local }));
vi.mock("../../engines/remote-stage.js", () => ({ askRemoteUnits: remote }));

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
const stoppedHere = (): string[] => local.mock.calls.flatMap(([question, units]) => (question === "stop" ? units : []));
const scopes = path.join(HUNDREDFOLD_HOME, "work-grants", "scopes");

afterEach(() => {
  setSessionGrantsReader(null);
  fs.rmSync(scopes, { recursive: true, force: true });
  vi.clearAllMocks();
  remote.mockImplementation(async (_destination, question, units) => obeys(question, units));
});

describe.skipIf(process.platform === "win32")("ending a session's allowance", () => {
  it("does nothing for a session no start of which asked for a scope", async () => {
    connect("command");
    sessionLaunch("/bin/sh", [], session.id);
    endSessionAllowance(session);
    await settle();
    expect(local).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  });

  it("stops exactly the units its starts asked for, once", async () => {
    connect();
    const units = [start(), start()];
    expect(units[0]).toMatch(UNIT);
    expect(units[1]).not.toBe(units[0]);
    endSessionAllowance(session);
    await settle();
    expect(stoppedHere()).toEqual(units);
    local.mockClear();
    endSessionAllowance(session);
    await settle();
    expect(local).not.toHaveBeenCalled();
    expect(fs.readdirSync(scopes)).toEqual([]);
  });

  it("does not name a start made after it", async () => {
    connect();
    const stopped = start();
    endSessionAllowance(session);
    const next = start();
    await settle();
    expect(stoppedHere()).toEqual([stopped]);
    endSessionAllowance(session);
    expect(stoppedHere()).toEqual([stopped, next]);
  });

  it("waits for an engine that has to finish first, and still names no start made since", async () => {
    connect();
    const stopped = start();
    let finish!: () => void;
    endSessionAllowance(session, new Promise<void>((resolve) => { finish = resolve; }));
    const next = start();
    await settle();
    expect(local).not.toHaveBeenCalled();
    finish();
    await settle();
    expect(stoppedHere()).toEqual([stopped]);
    expect(JSON.parse(fs.readFileSync(path.join(scopes, `${session.id}.json`), "utf8"))).toEqual({ local: [next] });
  });

  it("stops them on the host each was started on, even after work grants were switched off", async () => {
    connect();
    const there = start("agent@build-box");
    setSessionGrantsReader(null);
    endSessionAllowance(session);
    await settle();
    expect(remote).toHaveBeenCalledWith("agent@build-box", "stop", [there]);
    expect(local).not.toHaveBeenCalled();
  });

  it("asks a host it could not reach again at the next stop", async () => {
    connect();
    const there = start("agent@build-box");
    remote.mockResolvedValueOnce(null);
    endSessionAllowance(session);
    await settle();
    endSessionAllowance(session);
    await settle();
    expect(remote.mock.calls).toEqual([["agent@build-box", "stop", [there]], ["agent@build-box", "stop", [there]]]);
  });

  it("asks this machine again too, and does not fail the stop it could not do", async () => {
    connect();
    const unit = start();
    local.mockRejectedValueOnce(new Error("no bus"));
    expect(() => endSessionAllowance(session)).not.toThrow();
    await settle();
    endSessionAllowance(session);
    await settle();
    expect(stoppedHere()).toEqual([unit, unit]);
  });

  it.skipIf(process.getuid?.() === 0)("does not fail the stop when the record cannot be changed", async () => {
    connect();
    const unit = start();
    fs.chmodSync(scopes, 0o500);
    try {
      expect(() => endSessionAllowance(session)).not.toThrow();
      await settle();
      expect(stoppedHere()).toEqual([unit]);
    } finally {
      fs.chmodSync(scopes, 0o700);
    }
  });

  it("notes nothing for a start that belongs to no session", () => {
    connect();
    expect(sessionLaunch("/bin/sh", [], undefined).args.join(" ")).toContain("StartTransientUnit");
    expect(fs.existsSync(scopes)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("the record of a session that starts many times", () => {
  const recorded = (): string[] => (JSON.parse(fs.readFileSync(path.join(scopes, `${session.id}.json`), "utf8")) as Record<string, string[]>)["agent@build-box"]!;

  it("drops the starts that have ended, and never one too new to have its scope yet", async () => {
    connect();
    const units: string[] = [];
    // One early start left a server behind. None of the last ten has reached its host.
    remote.mockImplementation(async (_destination, _question, asked) => asked.filter((unit) => unit === units[3]));
    for (let i = 0; i < 20; i++) units.push(start("agent@build-box"));
    await vi.waitFor(() => expect(recorded()).toEqual([units[3], ...units.slice(10)]));
    expect(remote.mock.calls.map(([, question]) => question)).toEqual(["list"]);
  });

  it("stays small for a host that never answers", async () => {
    connect();
    remote.mockResolvedValue(null);
    const units = Array.from({ length: 260 }, () => start("agent@build-box"));
    // It is asked at every 20th start and no more, also once the record is full.
    await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(13));
    expect(recorded()).toEqual(units.slice(-200));
  });
});
