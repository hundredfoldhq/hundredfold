import { afterEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig, Session } from "../../shared/types.js";

const stopLocal = vi.fn(async (_gateway: string, _session: string) => {});
const stopRemote = vi.fn(async (_destination: string, _pattern: string) => {});
let remoteHost: string | undefined;

vi.mock("../session-scope.js", () => ({ stopSessionScopes: stopLocal }));
vi.mock("../../engines/remote-stage.js", () => ({ stopRemoteUnits: stopRemote }));
vi.mock("../../gateway/org-registry.js", () => ({ orgRegistry: () => new Map() }));
vi.mock("../../sessions/session-account.js", () => ({
  sessionRemoteTarget: () => (remoteHost ? { remoteHost, remoteUser: "agent" } : undefined),
}));

const { endSessionAllowance } = await import("../end-session.js");
const { remoteSessionPrelude, sessionLaunch, setSessionGrantsReader } = await import("../session-launch.js");

const session = { id: "1f2e3d4c-5b6a-7980-0000-000000000000", employee: null } as unknown as Session;
const config = () => ({}) as HundredfoldConfig;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const connect = (host: string) =>
  setSessionGrantsReader((asked) => (asked === host ? { gateway: "0a1b2c3d", backend: "enforced", wrap: null } : null));

afterEach(() => {
  setSessionGrantsReader(null);
  remoteHost = undefined;
  vi.clearAllMocks();
});

describe("ending a session's allowance", () => {
  it("does nothing, and reads no config, while the gateway has said nothing of any host", async () => {
    const read = vi.fn(config);
    endSessionAllowance(session, read);
    await settle();
    expect(read).not.toHaveBeenCalled();
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("stops the session's scopes on the gateway's machine", async () => {
    connect("local");
    endSessionAllowance(session, config);
    await settle();
    expect(stopLocal).toHaveBeenCalledWith("0a1b2c3d", session.id);
    expect(stopRemote).not.toHaveBeenCalled();
  });

  it("stops them on the host a remote session runs on", async () => {
    connect("agent@build-box");
    remoteHost = "build-box";
    endSessionAllowance(session, config);
    await settle();
    expect(stopRemote).toHaveBeenCalledWith("agent@build-box", "hundredfold-session-0a1b2c3d-1f2e3d4c-*.scope");
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("leaves a host without a backend alone", async () => {
    connect("local");
    remoteHost = "other-box";
    endSessionAllowance(session, config);
    await settle();
    expect(stopRemote).not.toHaveBeenCalled();
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("does not fail the stop when the host cannot be asked", async () => {
    connect("local");
    stopLocal.mockRejectedValueOnce(new Error("no bus"));
    expect(() => endSessionAllowance(session, config)).not.toThrow();
    await settle();
  });
});

describe("a session started in a scope before work grants were switched off", () => {
  const started = (host: string): void => {
    connect(host);
    if (host === "local") sessionLaunch("/bin/sh", [], session.id);
    else remoteSessionPrelude(host, session.id);
    setSessionGrantsReader(() => null);
  };

  it("has it ended at its stop, once", async () => {
    started("local");
    endSessionAllowance(session, config);
    await settle();
    expect(stopLocal).toHaveBeenCalledWith("0a1b2c3d", session.id);
    stopLocal.mockClear();
    endSessionAllowance(session, config);
    await settle();
    expect(stopLocal).not.toHaveBeenCalled();
  });

  it("has it ended on the host it was started on, even after its employee moved and the gateway restarted", async () => {
    started("agent@build-box");
    setSessionGrantsReader(null);
    endSessionAllowance(session, config);
    await settle();
    expect(stopRemote).toHaveBeenCalledWith("agent@build-box", "hundredfold-session-0a1b2c3d-1f2e3d4c-*.scope");
  });
});
