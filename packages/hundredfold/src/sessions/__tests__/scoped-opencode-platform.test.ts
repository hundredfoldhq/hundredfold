import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { makeSession } from "./helpers/session-fixture.js";

/**
 * A Windows gateway runs no department-scoped opencode session of its own (its private folders rely on POSIX file modes),
 * and every gate that decides where one may run says so with that reason. A scoped agent on a `remoteHost` runs it
 * there and is not refused. The gate's platform is mocked, so these run anywhere.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-scoped-platform-"));
process.env.HUNDREDFOLD_HOME = tmp;

const agents = vi.hoisted(() => new Map<string, { name: string; department: string; engine: string; remoteHost?: string }>());
vi.mock("../../gateway/org-registry.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  orgRegistry: () => agents,
}));
const spec = vi.hoisted(() => ({ value: undefined as undefined | { department: string; stageDir: string; skills: string[] } }));
vi.mock("../../engines/opencode-scoped-session.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scopedOpencodeSpecFor: () => spec.value,
}));

const host = vi.hoisted(() => ({ platform: "linux" as NodeJS.Platform }));
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => host.platform }));

// `lab` has one agent here and one on a host; `solo` has none on a host.
agents.set("lab-dev", { name: "lab-dev", department: "lab", engine: "opencode" });
agents.set("lab-remote", { name: "lab-remote", department: "lab", engine: "opencode", remoteHost: "box" });
agents.set("solo-dev", { name: "solo-dev", department: "solo", engine: "opencode" });

const SERVER = { engines: { opencode: { mode: "server" } } };
const RUN = { engines: { opencode: { mode: "run" } } };
const onPlatform = (value: NodeJS.Platform) => { host.platform = value; };

type Store = typeof import("../../work-items/store.js");
let store: Store;
let scope: typeof import("../../work-items/department-scope.js");

beforeAll(async () => {
  (await import("../../shared/db.js")).initDb();
  store = await import("../../work-items/store.js");
  scope = await import("../../work-items/department-scope.js");
  scope.setEmployeeDepartmentResolver((name) => agents.get(name ?? "")?.department);
  scope.setDepartmentScopeResolver((department) => (department === "lab" || department === "solo" ? "scoped" : "open"));
});

afterEach(() => onPlatform("linux"));
afterAll(() => {
  scope.setEmployeeDepartmentResolver(null);
  scope.setDepartmentScopeResolver(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const todo = (department: string, assignee?: string) => store.createWorkItem({ title: "t", source: "human", department, ...(assignee ? { assignee } : {}) }).id;

describe("a new session, a switch and a Todo's override on a Windows gateway", () => {
  it("refuse a local scoped agent on opencode with the platform reason, never naming the mode, and keep claude", async () => {
    const { scopedEngineRefusal, scopedSwitchRefusal } = await import("../scoped-engine.js");
    const { scopedOverrideRefusal } = await import("../../work-items/scoped-engine-override.js");
    const assigned = todo("lab", "lab-dev");
    const unassigned = todo("solo");
    onPlatform("win32");
    // The platform comes first: in run mode too, since changing the mode would not help.
    for (const config of [SERVER, RUN]) {
      const refusals = [
        scopedEngineRefusal("lab-dev", "opencode", config),
        scopedSwitchRefusal({ employee: "lab-dev" }, "opencode", config),
        scopedOverrideRefusal(assigned, "opencode", config),
        scopedOverrideRefusal(unassigned, "opencode", config),
      ];
      for (const why of refusals) {
        expect(why).toContain("Windows gateway");
        expect(why).not.toContain("engines.opencode.mode");
      }
      expect(scopedEngineRefusal("lab-dev", "claude", config)).toBeNull();
      expect(scopedSwitchRefusal({ employee: "lab-dev" }, "claude", config)).toBeNull();
      expect(scopedOverrideRefusal(assigned, "claude", config)).toBeNull();
    }
  });

  it("do not refuse an agent on a remote host, nor an unassigned Todo whose department has one", async () => {
    const { scopedEngineRefusal, scopedSwitchRefusal } = await import("../scoped-engine.js");
    const { scopedOverrideRefusal } = await import("../../work-items/scoped-engine-override.js");
    const assigned = todo("lab", "lab-remote");
    const unassigned = todo("lab");
    onPlatform("win32");
    expect(scopedEngineRefusal("lab-remote", "opencode", SERVER)).toBeNull();
    expect(scopedSwitchRefusal({ employee: "lab-remote" }, "opencode", SERVER)).toBeNull();
    expect(scopedOverrideRefusal(assigned, "opencode", SERVER)).toBeNull();
    expect(scopedOverrideRefusal(unassigned, "opencode", SERVER)).toBeNull();
    // The mode still counts on a host, and only the mode is named.
    expect(scopedEngineRefusal("lab-remote", "opencode", RUN)).toContain("while `engines.opencode.mode` is not `server`");
  });

  it("refuse nothing for the platform anywhere else", async () => {
    const { scopedEngineRefusal } = await import("../scoped-engine.js");
    for (const platform of ["linux", "darwin"] as const) {
      onPlatform(platform);
      expect(scopedEngineRefusal("lab-dev", "opencode", SERVER)).toBeNull();
    }
  });
});

describe("a fallback chain on a Windows gateway", () => {
  it("passes a local scoped session's opencode link over as scoped, and takes a remote one's", async () => {
    const { engineAllowedAsSubstitute } = await import("../substitute-filters.js");
    const { fallbackTargetRefusal } = await import("../fallback-target.js");
    const config = { ...SERVER, engines: { ...SERVER.engines, claude: {} } } as never;
    onPlatform("win32");
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "opencode", config)).toBe(false);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "claude", config)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: true }, "opencode", config)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: false, remote: false }, "opencode", config)).toBe(true);
    const session = makeSession({ employee: "lab-dev", scopeDepartment: "lab", engine: "claude" });
    const why = fallbackTargetRefusal(config, session, agents.get("lab-dev") as never, { engine: "opencode", model: "opencode-go/glm-5" });
    expect(why).toContain("Windows gateway");
    expect(why).not.toContain("engines.opencode.mode");
  });
});

describe("a turn on a Windows gateway", () => {
  const run = async (over: Record<string, unknown> = {}) => {
    const { OpencodeEngine } = await import("../../engines/opencode.js");
    const { OpencodeServerPool } = await import("../../engines/opencode-server.js");
    const { PtyLifecycleManager } = await import("../../engines/pty-lifecycle.js");
    const pool = new OpencodeServerPool(new PtyLifecycleManager({ maxLivePtys: 1, enforceLocalCap: false }), { limits: () => ({}) });
    const engine = new OpencodeEngine({ mode: () => "server", servers: pool });
    try {
      return await engine.run({ prompt: "go", cwd: tmp, sessionId: "scoped-1", model: "opencode-go/glm-5", ...over });
    } finally {
      await pool.stopAll();
    }
  };

  it("is refused with the reason before any folder is made", async () => {
    spec.value = { department: "lab", stageDir: tmp, skills: [] };
    const { scopedOpencodeDirsPath, ensureScopedOpencodeDirs } = await import("../../engines/opencode-scoped.js");
    onPlatform("win32");
    const result = await run();
    expect(result.error).toContain("cannot run on a Windows gateway");
    expect(fs.existsSync(scopedOpencodeDirsPath("scoped-1"))).toBe(false);
    expect(() => ensureScopedOpencodeDirs("scoped-1")).toThrow("Windows gateway");
  });

  it("is not refused for the platform on a remote host", async () => {
    spec.value = { department: "lab", stageDir: tmp, skills: [] };
    onPlatform("win32");
    // A target that names no department is refused for that, which the platform gate would have pre-empted.
    const result = await run({ remoteHost: "box", remoteCwd: "/srv/work" });
    expect(result.error).toContain("does not name the session's department");
    expect(result.error).not.toContain("Windows");
  });
});

describe("doctor on a Windows gateway", () => {
  const reading = (over: object = {}) => ({ employees: ["lab-dev", "lab-remote"], remote: ["lab-remote"], platform: "win32" as const, mode: "server" as const, version: undefined, versionProblem: "the opencode binary did not report its version", ...over });

  it("names the local agents for the platform, and says nothing of the gateway's binary for the remote ones", async () => {
    const { scopedOpencodeFindings } = await import("../../cli/doctor-opencode-scoped.js");
    const [local, remote, ...rest] = scopedOpencodeFindings(reading());
    expect(rest).toEqual([]);
    expect(local).toMatchObject({ level: "problem" });
    expect(local!.message).toContain("lab-dev (department-scoped) cannot run");
    expect(local!.message).toContain("Windows gateway");
    expect(local!.message).not.toContain("lab-remote");
    expect(remote).toEqual({ level: "ok", message: "opencode: lab-remote (department-scoped) run in server mode on their remote hosts." });
  });

  it("is one platform problem when none are remote, and still names run mode for the remote ones", async () => {
    const { scopedOpencodeFindings } = await import("../../cli/doctor-opencode-scoped.js");
    expect(scopedOpencodeFindings(reading({ employees: ["lab-dev"], remote: [] }))).toHaveLength(1);
    const findings = scopedOpencodeFindings(reading({ mode: "run" }));
    expect(findings).toHaveLength(2);
    expect(findings[1]!.message).toContain('engines.opencode.mode is "run"');
  });
});
