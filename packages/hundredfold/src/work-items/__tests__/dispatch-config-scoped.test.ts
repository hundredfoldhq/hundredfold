import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { HundredfoldConfig } from "../../shared/types.js";

// The scoped opencode platform gate reads this: pinned, so these hold on a Windows runner too.
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => "linux" }));

/** The configuration the dispatch gates read: opencode in server mode, so a scoped opencode override is runnable. */
const SERVER_MODE_CONFIG = { engines: { opencode: { mode: "server" } } };

/**
 * A department-scoped employee's sessions run only on claude, so an engine
 * override that is not claude on a Todo of a scoped department (or held by a
 * scoped employee) can never run. It is refused when set, and one stored before
 * that was true is refused at dispatch with the way out.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-dispatch-scoped-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Store = typeof import("../store.js");
type DispatchConfig = typeof import("../dispatch-config.js");
type Scope = typeof import("../department-scope.js");
let store: Store;
let dispatch: DispatchConfig;
let scope: Scope;

const SCOPED_MEMBER = "lab-dev";
const OPEN_MEMBER = "platform-dev";

beforeAll(async () => {
  (await import("../../shared/db.js")).initDb();
  store = await import("../store.js");
  dispatch = await import("../dispatch-config.js");
  scope = await import("../department-scope.js");
  scope.setEmployeeDepartmentResolver((employee) => (employee === SCOPED_MEMBER ? "lab" : employee === OPEN_MEMBER ? "platform" : undefined));
  scope.setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
});

afterAll(() => {
  scope.setEmployeeDepartmentResolver(null);
  scope.setDepartmentScopeResolver(null);
});

function config(): HundredfoldConfig {
  return {
    engines: {
      default: "claude",
      claude: { bin: "claude", model: "opus" },
      codex: { bin: "codex", model: "gpt-5.6-sol" },
    },
    models: {
      claude: { default: "opus", models: [{ id: "opus", supportsEffort: false }] },
      codex: { default: "gpt-5.6-sol", models: [{ id: "gpt-5.6-sol", supportsEffort: false }] },
    },
  } as unknown as HundredfoldConfig;
}

function todo(title: string, department: string | undefined, assignee?: string): string {
  return store.createWorkItem({ title, source: "human", ...(department ? { department } : {}), ...(assignee ? { assignee } : {}) }).id;
}

describe("a non-claude engine override on a scoped department's Todo", () => {
  it("is refused when set, with the scoped-engine message, and writes nothing", () => {
    const id = todo("scoped dept", "lab");
    const result = dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config());

    expect(result.ok).toBe(false);
    const error = result.ok === false ? result.error : "";
    expect(error).toContain('department "lab"');
    expect(error).toContain("run only on the claude or opencode engine");
    expect(error).toContain('"codex"');
    expect(dispatch.getTodoDispatchConfig(id)).toBeUndefined();
  });

  it("is refused for a sub-task whose root sits in the scoped department", () => {
    const root = todo("scoped root", "lab");
    const child = store.createWorkItem({ title: "child", source: "human", parentId: root }).id;
    expect(dispatch.setTodoDispatchConfig(child, { engine: "codex" }, config()).ok).toBe(false);
  });

  it("is refused for a scoped assignee, in the words a scoped session start would use", () => {
    const id = todo("scoped assignee", "lab", SCOPED_MEMBER);
    const result = dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config());

    expect(result.ok).toBe(false);
    const error = result.ok === false ? result.error : "";
    expect(error).toContain(`agent "${SCOPED_MEMBER}" is confined to department "lab"`);
    expect(dispatch.getTodoDispatchConfig(id)).toBeUndefined();
  });

  it("still accepts claude, and clearing the override", () => {
    const id = todo("scoped claude", "lab");
    expect(dispatch.setTodoDispatchConfig(id, { engine: "claude", model: "opus" }, config()).ok).toBe(true);
    expect(dispatch.setTodoDispatchConfig(id, { engine: null, model: null }, config()).ok).toBe(true);
  });
});

describe("an opencode engine override on a scoped department's Todo", () => {
  it("is runnable only in server mode: in run mode, or with the mode unset, it is refused for the department and for a scoped assignee", async () => {
    const { scopedOverrideRefusal } = await import("../scoped-engine-override.js");
    const unassigned = todo("scoped opencode override", "lab");
    const assigned = todo("scoped opencode assignee", "lab", SCOPED_MEMBER);
    for (const config of [{ engines: { opencode: { mode: "run" } } }, { engines: {} }]) {
      expect(scopedOverrideRefusal(unassigned, "opencode", config)).toContain("engines.opencode.mode");
      expect(scopedOverrideRefusal(assigned, "opencode", config)).toContain("engines.opencode.mode");
      expect(scopedOverrideRefusal(unassigned, "claude", config)).toBeNull();
    }
    expect(scopedOverrideRefusal(unassigned, "opencode", SERVER_MODE_CONFIG)).toBeNull();
    expect(scopedOverrideRefusal(assigned, "opencode", SERVER_MODE_CONFIG)).toBeNull();
    // An open agent's sessions are not confined, so the mode is not its override's concern.
    expect(scopedOverrideRefusal(todo("open agent", "lab", OPEN_MEMBER), "opencode", { engines: {} })).toBeNull();
  });
});

describe("an open agent holding a scoped department's Todo", () => {
  it("may have a non-claude override set and dispatched: its sessions are not claude-only", () => {
    const id = todo("open agent in scoped dept", "lab", OPEN_MEMBER);
    expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);

    const resolved = dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, OPEN_MEMBER);
    expect(resolved.ok && resolved.preamble.engine).toBe("codex");
    // The same stored override is still refused for a scoped member picking the Todo up.
    expect(dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, SCOPED_MEMBER).ok).toBe(false);
  });

  it("is judged by the runner named, not the department: a dispatch by an open system agent goes ahead", () => {
    const id = todo("open runner named", "lab");
    scope.setDepartmentScopeResolver(() => "open");
    try {
      expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);
    } finally {
      scope.setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
    }
    const resolved = dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, "todo-dispatcher");
    expect(resolved.ok && resolved.preamble.engine).toBe("codex");
  });
});

describe("the same override on an open department's Todo", () => {
  it("is accepted", () => {
    const id = todo("open dept", "platform", OPEN_MEMBER);
    expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);
    expect(dispatch.getTodoDispatchConfig(id)).toMatchObject({ engine: "codex" });
  });

  it("is accepted on a Todo with no department and no assignee", () => {
    const id = todo("no dept", undefined);
    expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);
  });
});

describe("an override stored before its Todo was scoped", () => {
  function storeBadOverride(id: string): void {
    // Set while the department was open, as it would have been before it was scoped.
    scope.setDepartmentScopeResolver(() => "open");
    try {
      expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);
    } finally {
      scope.setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
    }
  }

  it("is surfaced at dispatch, naming the Todo and the way out, instead of being honoured", () => {
    const id = todo("stale override", "lab");
    storeBadOverride(id);

    const resolved = dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, SCOPED_MEMBER);
    expect(resolved.ok).toBe(false);
    const error = resolved.ok === false ? resolved.error : "";
    expect(error).toContain(id);
    expect(error).toContain("engine: null");
    expect(error).toContain("run only on the claude or opencode engine");
  });

  it("is surfaced for a delegation that names no agent, since the department alone refuses it", () => {
    const id = todo("stale override, no agent", "lab");
    storeBadOverride(id);
    expect(dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, null).ok).toBe(false);
  });

  it("refuses a model-only patch on top of a stored non-claude engine", () => {
    const id = todo("stale override, model patch", "lab");
    storeBadOverride(id);
    expect(dispatch.setTodoDispatchConfig(id, { model: "gpt-5.6-sol" }, config()).ok).toBe(false);
  });

  it("does not trap a patch that leaves the override alone, and clearing it unblocks dispatch", () => {
    const id = todo("stale override, patched", "lab");
    storeBadOverride(id);

    expect(dispatch.setTodoDispatchConfig(id, { autoStart: false }, config()).ok).toBe(true);
    expect(dispatch.setTodoDispatchConfig(id, { engine: null }, config()).ok).toBe(true);
    expect(dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, SCOPED_MEMBER).ok).toBe(true);
  });

  it("does not touch an override on an open department's Todo", () => {
    const id = todo("open override", "platform", OPEN_MEMBER);
    expect(dispatch.setTodoDispatchConfig(id, { engine: "codex" }, config()).ok).toBe(true);
    const resolved = dispatch.resolveTodoDispatch(id, SERVER_MODE_CONFIG, OPEN_MEMBER);
    expect(resolved.ok && resolved.preamble.engine).toBe("codex");
  });
});
