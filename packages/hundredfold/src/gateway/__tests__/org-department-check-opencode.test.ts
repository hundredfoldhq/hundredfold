import { describe, expect, it } from "vitest";
import { scopedEmployeeRefusal } from "../org-department-check.js";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";

/**
 * FR-026 for a department-scoped employee: claude and opencode are the engines it may use. An opencode employee loads
 * locally; one with a remote host is refused, and says why, until its remote staging exists.
 */

const scoped = (slug: string) => (slug === "lab" ? "scoped" as const : "open" as const);
const remote = { root: "/mnt/remote-root", hosts: { box: {} } } as unknown as RemoteExecutionConfig;

describe("scopedEmployeeRefusal", () => {
  it("lets a scoped employee use claude (the default) or opencode", () => {
    expect(scopedEmployeeRefusal({ department: "lab" }, scoped, undefined)).toBeNull();
    expect(scopedEmployeeRefusal({ department: "lab", engine: "claude" }, scoped, undefined)).toBeNull();
    expect(scopedEmployeeRefusal({ department: "lab", engine: "opencode" }, scoped, undefined)).toBeNull();
  });

  it("refuses every other engine, naming both that are allowed", () => {
    for (const engine of ["codex", "pi", "gemini"]) {
      const why = scopedEmployeeRefusal({ department: "lab", engine }, scoped, undefined);
      expect(why).toContain('non-open department "lab"');
      expect(why).toContain("the claude or opencode engine");
      expect(why).toContain(`not "${engine}"`);
    }
  });

  it("holds an unscoped employee to nothing", () => {
    expect(scopedEmployeeRefusal({ department: "eng", engine: "codex" }, scoped, undefined)).toBeNull();
    expect(scopedEmployeeRefusal({ department: "eng", engine: "opencode", remoteHost: "box" }, scoped, remote)).toBeNull();
  });

  it("refuses a scoped opencode employee on a remote host, and says it runs on the gateway's machine for now", () => {
    const why = scopedEmployeeRefusal({ department: "lab", engine: "opencode", remoteHost: "box", remoteCwd: "/work" }, scoped, remote);
    expect(why).toContain('remote host "box"');
    expect(why).toContain("cannot run on a remote host yet");
    expect(why).toContain("gateway's own machine");
  });

  it("keeps judging a scoped claude employee's remote target by the remote target rules", () => {
    const why = scopedEmployeeRefusal({ department: "lab", engine: "claude", remoteHost: "box" }, scoped, remote);
    expect(why === null || !why.includes("cannot run on a remote host yet")).toBe(true);
  });
});
