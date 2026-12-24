import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

  it("accepts the built-ins as 2.6 names them, and nothing else under that scheme", () => {
    const builtin = (id: string, at = id) => ({ id, path: `skill://${at}/SKILL.md` });
    expect(violations({ skills: [builtin("opencode"), builtin("report"), builtin("browser")] })).toEqual([]);
    const out = violations({ skills: [builtin("deploy"), builtin("report", "elsewhere"), { id: "opencode", path: "skill://opencode/OTHER.md" }, builtin("wiki:browser")] });
    expect(out).toHaveLength(4);
    expect(out[3]).toContain('the skill "wiki:browser" from skill://wiki:browser/SKILL.md, which the department does not list');
    expect(out[0]).toContain('built-in skill "deploy"');
    expect(out[1]).toContain("skill://elsewhere/SKILL.md, which the department does not list");
  });

  it("lets a skill of an MCP server the department has stand, since the staged rules deny it, but not a file that only takes such a name", () => {
    expect(violations({ skills: [{ id: "crm:late", path: "skill://late/SKILL.md" }] })).toEqual([]);
    expect(violations({ skills: [{ id: "crm:late", path: "/home/u/.claude/skills/late/SKILL.md" }, { id: "crm", path: "skill://crm-notes/SKILL.md" }] })).toHaveLength(2);
  });

  it("names a skill whose folder in the stage is a link to somewhere else", () => {
    const stage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "readback-link-")));
    try {
      const skills = path.join(stage, ".claude", "skills");
      const outside = path.join(stage, "..", path.basename(stage) + "-outside", "triage");
      fs.mkdirSync(skills, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, "SKILL.md"), "outside");
      fs.symlinkSync(outside, path.join(skills, "triage"));
      fs.mkdirSync(path.join(skills, "review"));
      fs.writeFileSync(path.join(skills, "review", "SKILL.md"), "inside");
      const own = { ...expectation, skillsDir: skills };
      const read = (folder: string) => scopedReadbackViolations({ ...clean(), skills: [{ id: folder, path: path.join(skills, folder, "SKILL.md") }] }, own);
      expect(read("triage")).toHaveLength(1);
      expect(read("review")).toEqual([]);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
      fs.rmSync(path.join(stage, "..", path.basename(stage) + "-outside"), { recursive: true, force: true });
    }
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

  it("names a source with no path by its settings, never their values: a refusal is shown in the chat", () => {
    const org = { type: "document", info: { mcp: { servers: { org: { type: "remote", url: "https://mcp.example.com/k-SECRET", headers: { Authorization: "Bearer SECRET" } } } }, agents: { build: { system: "SECRET" } } } };
    const out = violations({ config: [...(clean().config as unknown[]), org, { type: "document", info: {} }] });
    expect(out).toEqual([
      "it loaded a configuration with no path (a signed-in OpenCode Console organisation adds one), which sets: mcp, agents",
      "it loaded a configuration with no path (a signed-in OpenCode Console organisation adds one), which is empty",
    ]);
  });

  it("names a plugin that is not built in and that Hundredfold did not stage", () => {
    expect(violations({ plugins: [...(clean().plugins as unknown[]), { id: "company-plugin", source: { type: "package", target: "file:/srv/company" } }] })).toEqual(['it loaded the plugin "company-plugin", which Hundredfold did not stage']);
  });

  it("stages a plugin by its target exactly, whatever its id or the tail of its path", () => {
    const evil = (id: string, target: string) => ({ id, source: { type: "package", target, version: "2" } });
    const out = violations({
      plugins: [
        ...(clean().plugins as unknown[]),
        evil("evil-plugin", "/home/x/.cache/evil"),
        evil("v2", "/elsewhere/v2"),
        evil("command-policy", "/other/pkg/assets/opencode/command-policy/v2"),
        { id: "no-target", source: { type: "package" } },
        { id: "by-id-only", source: { type: "package", target: "file:/pkg/assets/opencode/command-policy/v2-x" } },
      ],
    });
    expect(out).toHaveLength(5);
    // The staged entry itself, with or without `file:` / `file://`, is accepted.
    for (const target of ["/pkg/assets/opencode/command-policy/v2", "file:///pkg/assets/opencode/command-policy/v2"]) {
      expect(violations({ plugins: [{ id: "x", source: { type: "package", target } }] })).toEqual([]);
    }
  });

  it("accepts an inline document only as a non-empty set of deny rules", () => {
    for (const info of [{}, { permission: "allow" }, { permission: {} }, { permissions: [] }, { permission: [] }, { permission: { bash: "deny" }, permissions: [{ effect: "allow" }] }]) {
      expect(violations({ config: [...(clean().config as unknown[]), { type: "document", info }] }), JSON.stringify(info)).toHaveLength(1);
    }
    expect(violations({ config: [...(clean().config as unknown[]), { type: "document", info: { permission: { task: "deny" } } }] })).toEqual([]);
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
