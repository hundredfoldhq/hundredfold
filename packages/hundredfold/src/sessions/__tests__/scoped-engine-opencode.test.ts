import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../work-items/department-scope.js", () => ({
  scopedDepartmentOf: (employee: string | null | undefined) => (employee === "lab-dev" ? "lab" : null),
}));

import { isDepartmentScopedEmployee, scopedEngineRefusal, scopedSwitchRefusal } from "../scoped-engine.js";
import { engineAllowedAsSubstitute } from "../substitute-filters.js";
import { SCOPED_ENGINES, scopedEngineAllowed } from "../../shared/scoped-engines.js";

/** FR-026 for new sessions, switches and substitutes: one allowed set, claude and opencode. */

beforeEach(() => vi.clearAllMocks());

describe("the scoped engine set", () => {
  it("is claude and opencode, and nothing else", () => {
    expect([...SCOPED_ENGINES]).toEqual(["claude", "opencode"]);
    for (const engine of ["codex", "pi", "gemini", "", undefined, null]) expect(scopedEngineAllowed(engine)).toBe(false);
  });
});

describe("a new session of a scoped employee", () => {
  it("may start on claude or opencode, and is told both on any other engine", () => {
    expect(scopedEngineRefusal("lab-dev", "claude")).toBeNull();
    expect(scopedEngineRefusal("lab-dev", "opencode")).toBeNull();
    const why = scopedEngineRefusal("lab-dev", "codex")!;
    expect(why).toContain('department "lab"');
    expect(why).toContain("the claude or opencode engine");
    expect(why).toContain('"opencode"');
  });

  it("is judged by its department alone: an unscoped employee starts anywhere", () => {
    expect(scopedEngineRefusal("eng-dev", "codex")).toBeNull();
    expect(isDepartmentScopedEmployee("lab-dev")).toBe(true);
    expect(isDepartmentScopedEmployee("eng-dev")).toBe(false);
  });
});

describe("switching a scoped session's engine", () => {
  it("may go to claude or opencode, never to another engine", () => {
    const session = { employee: "lab-dev" };
    expect(scopedSwitchRefusal(session, "opencode")).toBeNull();
    expect(scopedSwitchRefusal(session, "claude")).toBeNull();
    expect(scopedSwitchRefusal(session, "pi")).toContain("the claude or opencode engine");
    expect(scopedSwitchRefusal({ employee: "eng-dev" }, "pi")).toBeNull();
  });
});

describe("a stand-in for a scoped session", () => {
  it("is a claude or opencode engine; a remote scoped session still takes only what runs on its host", () => {
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "opencode")).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "claude")).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "codex")).toBe(false);
    expect(engineAllowedAsSubstitute({ scoped: false, remote: false }, "codex")).toBe(true);
  });
});
