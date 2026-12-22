import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SCOPED_OPENCODE_MIN_VERSION,
  buildScopedConfigFarm,
  ensureScopedOpencodeDirs,
  realConfigHome,
  removeScopedOpencodeDirs,
  scopedOpencodeConfig,
  scopedOpencodeDirsPath,
  scopedOpencodeEnv,
  scopedOpencodeVersionProblem,
} from "../opencode-scoped.js";
import { buildOpencodeSessionConfigFor } from "../opencode-mcp.js";
import { opencodeProcessEnv } from "../opencode-launch.js";

/** The pure pieces of a department-scoped opencode server's confinement (engines/opencode-scoped.ts). */

describe("scopedOpencodeVersionProblem", () => {
  it("passes the verified release and newer OpenCode 2 releases", () => {
    expect(scopedOpencodeVersionProblem(SCOPED_OPENCODE_MIN_VERSION)).toBeUndefined();
    expect(scopedOpencodeVersionProblem("2.0.33")).toBeUndefined();
    expect(scopedOpencodeVersionProblem("v2.1.0")).toBeUndefined();
  });

  it("refuses 1.x, anything below the floor, and a binary that did not say, each with its reason", () => {
    expect(scopedOpencodeVersionProblem("1.19.0")).toMatch(/1\.x release/);
    expect(scopedOpencodeVersionProblem("2.0.31")).toMatch(/older than 2\.0\.32/);
    expect(scopedOpencodeVersionProblem("2.0.28")).toMatch(/older than 2\.0\.32/);
    expect(scopedOpencodeVersionProblem(undefined)).toMatch(/did not report its version/);
    for (const version of ["1.19.0", "2.0.31", undefined]) expect(scopedOpencodeVersionProblem(version)).toContain("OpenCode 2 2.0.32 or newer");
  });

  it("refuses a pre-release of the floor itself, which comes before the verified release, and keeps build metadata and later pre-releases", () => {
    for (const version of ["2.0.32-beta.1", "2.0.32-0", "2.0.32-rc.1+build.5"]) expect(scopedOpencodeVersionProblem(version), version).toContain("is older than 2.0.32");
    for (const version of ["2.0.32+build", "2.0.32+build-7", "2.0.33-beta.1", "2.1.0-dev"]) expect(scopedOpencodeVersionProblem(version), version).toBeUndefined();
  });
});

describe("scopedOpencodeConfig", () => {
  const rules = (...allowed: string[]) => [
    { action: "skill", resource: "*", effect: "deny" },
    ...["opencode", "report", "browser", ...allowed].map((resource) => ({ action: "skill", resource, effect: "allow" })),
  ];

  it("names the stage directory's CLAUDE.md and skills folder by absolute path, and denies every other skill", () => {
    expect(scopedOpencodeConfig("/stage/lab", ["triage"])).toEqual({
      instructions: ["/stage/lab/CLAUDE.md"],
      skills: ["/stage/lab/.claude/skills"],
      permissions: rules("triage"),
    });
  });

  it("names no skills folder for a department that lists none", () => {
    expect(scopedOpencodeConfig("/stage/lab", [])).toEqual({ instructions: ["/stage/lab/CLAUDE.md"], permissions: rules() });
  });

  it("allows a skill nested in a listed one by its own name, read where the stage's files are", () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), "scoped-skills-"));
    try {
      for (const dir of ["pack", "pack/parts/inner", "unlisted"]) {
        fs.mkdirSync(path.join(stage, ".claude", "skills", dir), { recursive: true });
        fs.writeFileSync(path.join(stage, ".claude", "skills", dir, "SKILL.md"), "x");
      }
      expect(scopedOpencodeConfig(stage, ["pack"]).permissions).toEqual(rules("pack", "inner"));
      // A stage on another host is not read: its skills' names are given.
      expect(scopedOpencodeConfig("/remote/stage", ["pack"], ["pack", "deep"]).permissions).toEqual(rules("pack", "deep"));
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it("is merged into the staged OpenCode 2 config, even when nothing else is staged", () => {
    const config = buildOpencodeSessionConfigFor(undefined, 2, [], undefined, scopedOpencodeConfig("/stage/lab", ["triage"]));
    expect(config).toMatchObject({ instructions: ["/stage/lab/CLAUDE.md"], skills: ["/stage/lab/.claude/skills"], mcp: { servers: {} } });
    expect(buildOpencodeSessionConfigFor(undefined, 2)).toBeUndefined();
  });

  it("is staged beside the confined MCP servers and the gateway's plugins", () => {
    const mcp = { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } };
    const config = buildOpencodeSessionConfigFor(mcp, 2, ["file:/p/policy"], undefined, scopedOpencodeConfig("/stage/lab", []));
    expect(config).toMatchObject({ instructions: ["/stage/lab/CLAUDE.md"], plugins: ["file:/p/policy"], mcp: { servers: { hundredfold: { codemode: false } } } });
    expect(config).not.toHaveProperty("skills");
  });
});

describe("scopedOpencodeEnv", () => {
  const dirs = { configHome: "/run/scoped/config", home: "/run/scoped/home" };
  const base = {
    HOME: "/home/real",
    XDG_DATA_HOME: "/home/real/.local/share",
    XDG_CONFIG_HOME: "/home/real/.config",
    PATH: "/usr/bin",
    OPENCODE_CONFIG_DIR: "/operator/opencode",
    OPENCODE_CONFIG_CONTENT: '{"permission":{"bash":"allow"}}',
    OPENCODE_PERMISSION: '{"*":"allow"}',
  };

  it("drops the inherited configuration inputs, switches discovery off and gives the process its own config home and home", () => {
    const env = scopedOpencodeEnv(base, dirs);
    for (const name of ["OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT", "OPENCODE_PERMISSION"]) expect(env).not.toHaveProperty(name);
    expect(env).toMatchObject({
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      XDG_CONFIG_HOME: "/run/scoped/config",
      OPENCODE_TEST_HOME: "/run/scoped/home",
    });
  });

  it("sets both project-config switches over any inherited value, since the loader reads the newer name first", () => {
    for (const inherited of ["0", "", "false"]) {
      const env = scopedOpencodeEnv({ ...base, OPENCODE_CONFIG_PROJECT_DISABLE: inherited, OPENCODE_DISABLE_PROJECT_CONFIG: inherited, OPENCODE_CONFIG: "/operator/opencode.json", OPENCODE_CLI_CONFIG_CONTENT: "{}", OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "0" }, dirs);
      expect(env).toMatchObject({ OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1" });
      for (const name of ["OPENCODE_CONFIG", "OPENCODE_CLI_CONFIG_CONTENT", "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS"]) expect(env).not.toHaveProperty(name);
    }
  });

  it("leaves HOME, XDG_DATA_HOME and everything else as it found them, and does not change its input", () => {
    const env = scopedOpencodeEnv(base, dirs);
    expect(env).toMatchObject({ HOME: "/home/real", XDG_DATA_HOME: "/home/real/.local/share", PATH: "/usr/bin" });
    expect(base.OPENCODE_CONFIG_CONTENT).toBeDefined();
    expect(base.XDG_CONFIG_HOME).toBe("/home/real/.config");
  });

  it("takes Hundredfold's own inline config on top, built from no inherited value", () => {
    const own = opencodeProcessEnv({ disableFff: true, disableSubagents: true });
    const env = { ...scopedOpencodeEnv(base, dirs), ...own };
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: { subagent: "deny", task: "deny" } });
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain("bash");
  });
});

// Folders, links, mode bits and uids are POSIX's; a Windows gateway runs no scoped opencode session of its own.
describe.skipIf(process.platform === "win32")("the config farm", () => {
  const made: string[] = [];
  const tmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scoped-farm-"));
    made.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("links every entry of the real config home except opencode, which is an empty real folder", () => {
    const real = tmp();
    fs.mkdirSync(path.join(real, "git"));
    fs.writeFileSync(path.join(real, "git", "config"), "[user]\n");
    fs.mkdirSync(path.join(real, "gh"));
    fs.mkdirSync(path.join(real, "opencode"));
    fs.writeFileSync(path.join(real, "opencode", "opencode.json"), "{}");
    fs.writeFileSync(path.join(real, "opencode", "AGENTS.md"), "operator instructions");
    const farm = path.join(tmp(), "farm");

    buildScopedConfigFarm(real, farm);

    expect(fs.readdirSync(farm).sort()).toEqual(["gh", "git", "opencode"]);
    expect(fs.lstatSync(path.join(farm, "git")).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(farm, "git", "config"), "utf8")).toBe("[user]\n");
    expect(fs.lstatSync(path.join(farm, "opencode")).isDirectory()).toBe(true);
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    // Nothing of the operator's opencode configuration is reachable through the farm.
    expect(fs.existsSync(path.join(farm, "opencode", "opencode.json"))).toBe(false);
  });

  it("is rebuilt from nothing each time: a link dropped or added follows, and the real folder is never touched", () => {
    const real = tmp();
    fs.mkdirSync(path.join(real, "git"));
    const farm = path.join(tmp(), "farm");
    buildScopedConfigFarm(real, farm);
    fs.writeFileSync(path.join(farm, "opencode", "planted.json"), "{}");
    fs.rmSync(path.join(real, "git"), { recursive: true });
    fs.mkdirSync(path.join(real, "gh"));

    buildScopedConfigFarm(real, farm);

    expect(fs.readdirSync(farm).sort()).toEqual(["gh", "opencode"]);
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    expect(fs.readdirSync(real).sort()).toEqual(["gh"]);
  });

  it("is just the empty opencode folder when there is no real config home", () => {
    const farm = path.join(tmp(), "farm");
    buildScopedConfigFarm(path.join(tmp(), "absent"), farm);
    expect(fs.readdirSync(farm)).toEqual(["opencode"]);
  });

  describe("the shared folder it lives under", () => {
    // Under a temporary folder of the test's own (TMPDIR), so the predictable name is the test's to pre-empt.
    const withTmp = (): { root: string; real: string } => {
      const base = fs.realpathSync(tmp());
      vi.stubEnv("TMPDIR", base);
      return { root: path.dirname(scopedOpencodeDirsPath("probe")), real: tmp() };
    };
    afterEach(() => vi.unstubAllEnvs());

    it("is made closed to other users, and reused when it is already ours", () => {
      const { root, real } = withTmp();
      ensureScopedOpencodeDirs("a", real);
      expect(fs.lstatSync(root).mode & 0o777).toBe(0o700);
      expect(() => ensureScopedOpencodeDirs("b", real)).not.toThrow();
    });

    it("is refused when it is open to other users", () => {
      const { root, real } = withTmp();
      fs.mkdirSync(root, { mode: 0o755 });
      fs.chmodSync(root, 0o755);
      expect(() => ensureScopedOpencodeDirs("a", real)).toThrow(/open to other users/);
    });

    it("is refused when it is a link, even to a folder that is ours", () => {
      const { root, real } = withTmp();
      const elsewhere = tmp();
      fs.symlinkSync(elsewhere, root);
      expect(() => ensureScopedOpencodeDirs("a", real)).toThrow(/not a plain folder/);
      expect(fs.readdirSync(elsewhere)).toEqual([]);
    });

    it("is refused when it belongs to another user", () => {
      const { root, real } = withTmp();
      fs.mkdirSync(root, { mode: 0o700 });
      // The folder is ours, and the process now claims to be somebody else.
      const uid = vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
      try {
        expect(() => ensureScopedOpencodeDirs("a", real)).toThrow(/belongs to another user/);
      } finally {
        uid.mockRestore();
      }
    });
  });

  it("the real config home is XDG_CONFIG_HOME when absolute, else ~/.config", () => {
    expect(realConfigHome({ XDG_CONFIG_HOME: "/x/config", HOME: "/h" })).toBe("/x/config");
    expect(realConfigHome({ XDG_CONFIG_HOME: "relative", HOME: "/h" })).toBe("/h/.config");
    expect(realConfigHome({ HOME: "/h" })).toBe("/h/.config");
  });

  it("a session's folders hold the farm and an empty home, rebuilt at each start, and go away with the session", () => {
    const real = tmp();
    fs.mkdirSync(path.join(real, "git"));
    const id = `farm-session-${Date.now()}`;
    try {
      const dirs = ensureScopedOpencodeDirs(id, real);
      expect(dirs.configHome).toBe(path.join(scopedOpencodeDirsPath(id), "config"));
      expect(fs.readdirSync(dirs.configHome).sort()).toEqual(["git", "opencode"]);
      expect(fs.readdirSync(dirs.home)).toEqual([]);
      fs.writeFileSync(path.join(dirs.home, "stale"), "x");
      expect(fs.readdirSync(ensureScopedOpencodeDirs(id, real).home)).toEqual([]);
    } finally {
      removeScopedOpencodeDirs(id);
    }
    expect(fs.existsSync(scopedOpencodeDirsPath(id))).toBe(false);
    expect(fs.existsSync(real)).toBe(true);
  });
});
