import { describe, expect, it } from "vitest";
import { scopedReadbackViolations, type ScopedReadback, type ScopedReadbackExpectation } from "../opencode-scoped-readback.js";

/**
 * What a scoped server may have loaded (opencode-scoped-readback.ts), judged on the shapes a real OpenCode 2.0.32 answers
 * with: every answer outside the department's set is a sentence, and an answer that is not a list is one too.
 */

const expectation: ScopedReadbackExpectation = {
  mcp: ["hundredfold", "crm"],
  skillsDir: "/stage/lab/.claude/skills",
  skills: ["triage", "review"],
  configSources: ["/gw/tmp/opencode/s.server/opencode.json", "/tmp/scoped/s/config/opencode"],
  plugins: ["file:/pkg/assets/opencode/command-policy/v2"],
};

const clean = (): ScopedReadback => ({
  mcp: [{ name: "hundredfold", status: { status: "connected" } }, { name: "crm", status: { status: "pending" } }],
  skills: [
    { id: "opencode", name: "OpenCode", path: "/builtin/opencode.md" },
    { id: "report", name: "Report", path: "/builtin/report.md" },
    { id: "triage", name: "triage", path: "/stage/lab/.claude/skills/triage/SKILL.md" },
  ],
  config: [
    { type: "directory", path: "/tmp/scoped/s/config/opencode" },
    { type: "document", path: "/gw/tmp/opencode/s.server/opencode.json", info: {} },
    { type: "document", info: { permissions: [{ action: "subagent", resource: "*", effect: "deny" }] } },
  ],
  plugins: [
    { id: "opencode.agent", source: { type: "builtin" } },
    { id: "hundredfold-command-policy", source: { type: "package", target: "file:/pkg/assets/opencode/command-policy/v2", version: "1.0.0" } },
  ],
});

const violations = (over: Partial<ScopedReadback>) => scopedReadbackViolations({ ...clean(), ...over }, expectation);

describe("scopedReadbackViolations", () => {
  it("finds nothing outside the set in what a scoped server loads", () => {
    expect(scopedReadbackViolations(clean(), expectation)).toEqual([]);
  });

  it("names an MCP server the department does not list", () => {
    expect(violations({ mcp: [{ name: "hundredfold" }, { name: "ancestor-marker" }] })).toEqual(['it loaded the MCP server "ancestor-marker", which the department does not list']);
  });

  it("names a skill from anywhere but the stage's skills folder, one in it that the department does not list, and a made-up built-in", () => {
    const out = violations({
      skills: [
        { id: "home-skill", path: "/home/u/.claude/skills/home-skill/SKILL.md" },
        { id: "sneaky", path: "/stage/lab/.claude/skills/sneaky/SKILL.md" },
        { id: "report", path: "/builtin/report.md" },
        { id: "deploy", path: "/builtin/deploy.md" },
        { id: "escape", path: "/stage/lab/.claude/skills/../../other/SKILL.md" },
        { id: "triage", path: "/stage/lab/.claude/skills/triage/SKILL.md" },
      ],
    });
    expect(out).toHaveLength(4);
    expect(out.join("\n")).toMatch(/home-skill.*\/home\/u/);
    expect(out.join("\n")).toContain('"sneaky"');
    expect(out.join("\n")).toContain('built-in skill "deploy"');
    expect(out.join("\n")).toContain('"escape"');
  });

  it("names configuration from anywhere but the staged file and the empty config folder, and inline settings that are not deny rules", () => {
    const out = violations({
      config: [
        ...(clean().config as unknown[]),
        { type: "document", path: "/etc/opencode/opencode.json" },
        { type: "directory", path: "/stage/.opencode" },
        { type: "document", info: { permission: { bash: "allow" } } },
        { type: "document", info: { mcp: { servers: {} }, permissions: [{ effect: "deny" }] } },
      ],
    });
    expect(out).toHaveLength(4);
    expect(out.join("\n")).toContain("/etc/opencode/opencode.json");
    expect(out.join("\n")).toContain("/stage/.opencode");
  });

  it("names a plugin that is not built in and that Hundredfold did not stage", () => {
    expect(violations({ plugins: [...(clean().plugins as unknown[]), { id: "company-plugin", source: { type: "package", target: "file:/srv/company" } }] })).toEqual(['it loaded the plugin "company-plugin", which Hundredfold did not stage']);
  });

  it("treats an answer that is not a list as one that could not be read", () => {
    expect(violations({ mcp: undefined, skills: { data: [] }, config: "x", plugins: null })).toEqual([
      "its MCP servers could not be read",
      "its skills could not be read",
      "its configuration sources could not be read",
      "its plugins could not be read",
    ]);
  });
});
