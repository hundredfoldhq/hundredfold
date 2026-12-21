import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../work-items/department-scope.js", () => ({
  scopedDepartmentOf: (employee: string | null | undefined) => (employee === "lab-dev" ? "lab" : null),
}));

import { isDepartmentScopedEmployee, scopedEngineRefusal, scopedSwitchRefusal } from "../scoped-engine.js";
import { engineAllowedAsSubstitute } from "../substitute-filters.js";
import { SCOPED_ENGINES, scopedEngineAllowed } from "../../shared/scoped-engines.js";

// The scoped opencode platform gate reads this: pinned, so these hold on a Windows runner too.
vi.mock("../../shared/gateway-platform.js", () => ({ gatewayPlatform: () => "linux" }));

/** FR-026 for new sessions, switches and substitutes: one allowed set, claude and opencode. */

beforeEach(() => vi.clearAllMocks());

const SERVER = { engines: { opencode: { mode: "server" } } };
const RUN = { engines: { opencode: { mode: "run" } } };
const UNSET = { engines: {} };

describe("the scoped engine set", () => {
  it("is claude and opencode, and nothing else", () => {
    expect([...SCOPED_ENGINES]).toEqual(["claude", "opencode"]);
    for (const engine of ["codex", "pi", "gemini", "", undefined, null]) expect(scopedEngineAllowed(engine)).toBe(false);
  });
});

describe("a new session of a scoped employee", () => {
  it("may start on claude or opencode, and is told both on any other engine", () => {
    expect(scopedEngineRefusal("lab-dev", "claude", SERVER)).toBeNull();
    expect(scopedEngineRefusal("lab-dev", "opencode", SERVER)).toBeNull();
    const why = scopedEngineRefusal("lab-dev", "codex", SERVER)!;
    expect(why).toContain('department "lab"');
    expect(why).toContain("the claude or opencode engine");
    expect(why).toContain('"opencode"');
  });

  it("is judged by its department alone: an unscoped employee starts anywhere", () => {
    expect(scopedEngineRefusal("eng-dev", "codex", SERVER)).toBeNull();
    expect(isDepartmentScopedEmployee("lab-dev")).toBe(true);
    expect(isDepartmentScopedEmployee("eng-dev")).toBe(false);
  });
});

describe("switching a scoped session's engine", () => {
  it("may go to claude or opencode, never to another engine", () => {
    const session = { employee: "lab-dev" };
    expect(scopedSwitchRefusal(session, "opencode", SERVER)).toBeNull();
    expect(scopedSwitchRefusal(session, "claude", SERVER)).toBeNull();
    expect(scopedSwitchRefusal(session, "pi", SERVER)).toContain("the claude or opencode engine");
    expect(scopedSwitchRefusal({ employee: "eng-dev" }, "pi", SERVER)).toBeNull();
  });
});

describe("a stand-in for a scoped session", () => {
  it("is a claude or opencode engine, on a host too: a remote scoped session takes what runs on its host", () => {
    expect(engineAllowedAsSubstitute({ scoped: true, remote: true }, "opencode", SERVER)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: true }, "claude", SERVER)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: true }, "codex", SERVER)).toBe(false);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: true }, "opencode", RUN)).toBe(false);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "opencode", SERVER)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "claude", SERVER)).toBe(true);
    expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "codex", SERVER)).toBe(false);
    expect(engineAllowedAsSubstitute({ scoped: false, remote: false }, "codex", SERVER)).toBe(true);
  });
});

describe("opencode for a scoped session needs the server mode, the default being run", () => {
  it("refuses a new session and a switch to opencode in run mode and when the mode is unset, and still takes claude", () => {
    for (const config of [RUN, UNSET]) {
      expect(scopedEngineRefusal("lab-dev", "opencode", config)).toContain("engines.opencode.mode");
      expect(scopedSwitchRefusal({ employee: "lab-dev" }, "opencode", config)).toContain("engines.opencode.mode");
      expect(scopedEngineRefusal("lab-dev", "claude", config)).toBeNull();
      expect(scopedSwitchRefusal({ employee: "lab-dev" }, "claude", config)).toBeNull();
      expect(scopedEngineRefusal("eng-dev", "opencode", config)).toBeNull();
    }
  });

  it("is no stand-in in run mode, so a chain walks past it to the links after it", () => {
    for (const config of [RUN, UNSET]) {
      expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "opencode", config)).toBe(false);
      expect(engineAllowedAsSubstitute({ scoped: true, remote: false }, "claude", config)).toBe(true);
      // An unscoped session never reads the mode.
      expect(engineAllowedAsSubstitute({ scoped: false, remote: false }, "opencode", config)).toBe(true);
    }
  });
});
