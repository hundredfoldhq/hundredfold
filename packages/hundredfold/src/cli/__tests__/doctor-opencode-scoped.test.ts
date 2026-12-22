import { describe, expect, it } from "vitest";
import { scopedOpencodeFindings } from "../doctor-opencode-scoped.js";
import { doctorFindings } from "../doctor.js";
import { scopedOpencodeVersionProblem } from "../../engines/opencode-scoped.js";

/** `doctor` names what would refuse a department-scoped opencode employee's turn: server mode and the version floor. */

const reading = (over: Partial<Parameters<typeof scopedOpencodeFindings>[0]> = {}) => {
  const version = "version" in over ? over.version : "2.0.32";
  return { employees: ["lab-qa", "lab-dev"], platform: "linux" as const, mode: "server" as const, version, versionProblem: scopedOpencodeVersionProblem(version), ...over };
};

describe("scopedOpencodeFindings", () => {
  it("is one ok line naming the employees when the mode is server and the binary is at the floor", () => {
    expect(scopedOpencodeFindings(reading())).toEqual([{ level: "ok", message: "opencode: lab-qa, lab-dev (department-scoped) run in server mode on opencode 2.0.32." }]);
  });

  it("names run mode as a problem", () => {
    const [finding, ...rest] = scopedOpencodeFindings(reading({ mode: "run" }));
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ level: "problem" });
    expect(finding!.message).toContain('engines.opencode.mode is "run"');
    expect(finding!.message).toContain("lab-qa, lab-dev");
  });

  it("names a binary below the floor, a 1.x one and one that did not say its version", () => {
    for (const version of ["2.0.31", "1.19.0", undefined]) {
      const [finding] = scopedOpencodeFindings(reading({ version }));
      expect(finding).toMatchObject({ level: "problem" });
      expect(finding!.message).toContain("cannot run:");
      expect(finding!.message).toContain("OpenCode 2 2.0.32 or newer");
    }
  });

  it("names both problems when both hold", () => {
    expect(scopedOpencodeFindings(reading({ mode: "run", version: "1.19.0" }))).toHaveLength(2);
  });

  it("joins the report doctor prints, and is absent without a reading", () => {
    expect(doctorFindings({ scopedOpencode: reading({ mode: "run" }) }).some((f) => f.message.includes("department-scoped"))).toBe(true);
    expect(doctorFindings({}).some((f) => f.message.includes("department-scoped"))).toBe(false);
  });
});
