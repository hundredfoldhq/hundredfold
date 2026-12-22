import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";
import type { SessionRemoteTarget } from "../../shared/types.js";
import { makeSession } from "./helpers/session-fixture.js";

// The scoped opencode platform gate reads this: pinned, so these hold on a Windows runner too.
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => "linux" }));

/**
 * Every gate that decides where a department-scoped session on a remote host may run asks the same question, and
 * agrees with what the remote turn will accept: the new-session gate, the engine switch, a Todo's engine override, the
 * fallback chain's stand-in filter, the turn gate and the remote staging. A gate that said yes to an engine every turn is
 * then refused on (or no to one a turn would run) leaves a session that looks started and never runs.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-scoped-remote-gates-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Scope = typeof import("../../work-items/department-scope.js");
type Store = typeof import("../../work-items/store.js");
let scope: Scope;
let store: Store;

const MEMBER = "lab-dev";
const remote = { root: "/srv/root", mount: "/mnt/hundredfold" } as RemoteExecutionConfig;
const STAGE = "/srv/root/.hundredfold-departments/lab";
const target: SessionRemoteTarget = { remoteHost: "box", remoteCwd: STAGE, remoteDepartment: "lab", remoteWorkArea: "/srv/root/work" };
const facts = { stageDir: "/home/u/.hundredfold-remote-stage" };

const ENGINES = ["claude", "opencode", "pi", "codex", "musecode"] as const;
const SERVER = { engines: { opencode: { mode: "server" } } };
const RUN = { engines: { opencode: { mode: "run" } } };

beforeAll(async () => {
  (await import("../../shared/db.js")).initDb();
  store = await import("../../work-items/store.js");
  scope = await import("../../work-items/department-scope.js");
  scope.setEmployeeDepartmentResolver((employee) => (employee === MEMBER ? "lab" : undefined));
  scope.setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
});

afterAll(() => {
  scope.setEmployeeDepartmentResolver(null);
  scope.setDepartmentScopeResolver(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** What each gate says of `engine`: true when it lets a scoped remote session run there. */
async function verdicts(engine: string, config: typeof SERVER) {
  const { scopedEngineRefusal, scopedSwitchRefusal } = await import("../scoped-engine.js");
  const { engineAllowedAsSubstitute } = await import("../substitute-filters.js");
  const { scopedOverrideRefusal } = await import("../../work-items/scoped-engine-override.js");
  const { refuseScopedTurn } = await import("../turn/scoped-turn.js");
  const { scopedRemoteDepartment } = await import("../../engines/remote-department-stage.js");
  const assigned = store.createWorkItem({ title: "assigned", source: "human", department: "lab", assignee: MEMBER }).id;
  const unassigned = store.createWorkItem({ title: "unassigned", source: "human", department: "lab" }).id;
  const session = makeSession({ employee: MEMBER, scopeDepartment: "lab", engine: engine as never });
  return {
    create: scopedEngineRefusal(MEMBER, engine, config) === null,
    switch: scopedSwitchRefusal(session, engine, config) === null,
    overrideNamed: scopedOverrideRefusal(assigned, engine, config) === null,
    overrideUnassigned: scopedOverrideRefusal(unassigned, engine, config) === null,
    substitute: engineAllowedAsSubstitute({ scoped: true, remote: true }, engine as never, config),
    // The turn gate and the staging do not read the mode: the engine states it when a turn meets it.
    turn: refuseScopedTurn(session, undefined, true) === undefined,
    staging: (() => {
      try {
        return scopedRemoteDepartment(target, remote, facts, engine as never) === "lab";
      } catch {
        return false;
      }
    })(),
  };
}

describe("the gates for a scoped session on a remote host", () => {
  it("agree for every engine with opencode in server mode: claude and opencode pass, every other engine is refused everywhere", async () => {
    for (const engine of ENGINES) {
      const expected = engine === "claude" || engine === "opencode";
      expect(await verdicts(engine, SERVER), engine).toEqual({
        create: expected, switch: expected, overrideNamed: expected, overrideUnassigned: expected, substitute: expected, turn: expected, staging: expected,
      });
    }
  });

  it("agree in run mode, where opencode cannot be read back: every gate that places a session refuses it, claude still passes", async () => {
    const claude = await verdicts("claude", RUN);
    expect(Object.values(claude).every(Boolean)).toBe(true);
    const opencode = await verdicts("opencode", RUN);
    expect({ create: opencode.create, switch: opencode.switch, overrideNamed: opencode.overrideNamed, overrideUnassigned: opencode.overrideUnassigned, substitute: opencode.substitute })
      .toEqual({ create: false, switch: false, overrideNamed: false, overrideUnassigned: false, substitute: false });
    // The turn gate and the staging are the engine's allowed set; the mode refusal is the engine's own, on the turn (opencode-scoped-engine.test.ts).
    expect(opencode.turn && opencode.staging).toBe(true);
  });

  it("do not depend on the host: the same answers for a scoped session that is not on one", async () => {
    const { engineAllowedAsSubstitute } = await import("../substitute-filters.js");
    for (const engine of ENGINES) {
      expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, engine, SERVER), engine).toBe(engine === "claude" || engine === "opencode");
    }
  });
});
