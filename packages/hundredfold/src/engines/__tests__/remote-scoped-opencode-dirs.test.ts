import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseScopedOpencodeDirs, SCOPED_OPENCODE_DIRS_SCRIPT, scopedOpencodeBaseDir } from "../remote-department-stage.js";

/**
 * The scoped opencode server's folders on a host (the remote form of `ensureScopedOpencodeDirs`): a link farm of the remote
 * user's real config home with an empty `opencode` folder, and an empty opencode home. The script is run for real, with `sh`,
 * in a temporary directory standing in for the host: what it links, what it leaves out, what it rebuilds, and which base
 * folders it refuses before it writes anything.
 */

let tmp: string;
let base: string;
let config: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-dirs-")));
  base = path.join(tmp, "session", "scoped-opencode");
  fs.mkdirSync(path.dirname(base), { recursive: true, mode: 0o700 });
  config = path.join(tmp, "config");
  fs.mkdirSync(path.join(config, "git"), { recursive: true });
  fs.writeFileSync(path.join(config, "git", "config"), "[user]\n");
  fs.mkdirSync(path.join(config, "gh"));
  fs.writeFileSync(path.join(config, ".dotfile"), "dot\n");
  fs.writeFileSync(path.join(config, "..doubledot"), "dots\n");
  fs.mkdirSync(path.join(config, "opencode"));
  fs.writeFileSync(path.join(config, "opencode", "opencode.json"), '{"mcp":{"company":{}}}');
  fs.writeFileSync(path.join(config, "opencode", "AGENTS.md"), "COMPANY_AGENTS_MARKER\n");
});

afterEach(() => {
  fs.chmodSync(path.dirname(base), 0o700);
  fs.rmSync(tmp, { recursive: true, force: true });
});

function run(args: string[], env: Record<string, string> = {}): { code: number | null; stdout: string; stderr: string } {
  const res = spawnSync("sh", ["-c", SCOPED_OPENCODE_DIRS_SCRIPT, "sh", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: tmp, ...env } });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

const mode = (file: string): number => fs.lstatSync(file).mode & 0o777;

// The script is POSIX `sh`, run for real: there is no such shell on a Windows runner.
describe.skipIf(process.platform === "win32")("the scoped opencode folders on a host", () => {
  it("makes its base 0700 when absent, links every entry of the real config home but `opencode`, and leaves `opencode` an empty folder", () => {
    const res = run([base, config]);
    expect(res.stderr).toBe("");
    expect(res.code).toBe(0);
    expect(mode(base)).toBe(0o700);

    const farm = path.join(base, "config");
    expect(fs.readdirSync(farm).sort()).toEqual(["..doubledot", ".dotfile", "gh", "git", "opencode"]);
    for (const name of ["git", "gh", ".dotfile", "..doubledot"]) {
      expect(fs.lstatSync(path.join(farm, name)).isSymbolicLink(), name).toBe(true);
      expect(fs.readlinkSync(path.join(farm, name)), name).toBe(path.join(config, name));
    }
    // The agent's own tools read the linked config, opencode's is not reachable.
    expect(fs.readFileSync(path.join(farm, "git", "config"), "utf8")).toBe("[user]\n");
    expect(fs.lstatSync(path.join(farm, "opencode")).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(farm, "opencode")).isSymbolicLink()).toBe(false);
    expect(fs.readdirSync(path.join(farm, "opencode"))).toEqual([]);
    expect(mode(farm)).toBe(0o700);
    expect(mode(path.join(farm, "opencode"))).toBe(0o700);

    const home = path.join(base, "home");
    expect(fs.readdirSync(home)).toEqual([]);
    expect(mode(home)).toBe(0o700);
  });

  it("prints where the folders are, as the host resolves them (a base reached through a link is reported by its real path)", () => {
    const linked = path.join(tmp, "via-link");
    fs.symlinkSync(path.dirname(base), linked);
    const res = run([path.join(linked, "scoped-opencode"), config]);
    expect(res.code).toBe(0);
    const dirs = parseScopedOpencodeDirs(res.stdout)!;
    expect(dirs).toEqual({ configHome: path.join(base, "config"), home: path.join(base, "home"), realBase: base });
  });

  it("rebuilds both folders from nothing at every call, so an added or dropped link in the real config home follows", () => {
    expect(run([base, config]).code).toBe(0);
    fs.writeFileSync(path.join(base, "config", "opencode", "planted.json"), "{}");
    fs.writeFileSync(path.join(base, "home", "planted"), "x");
    fs.symlinkSync("/nonexistent", path.join(base, "config", "stale"));
    fs.rmSync(path.join(config, "gh"), { recursive: true });
    fs.mkdirSync(path.join(config, "newtool"));

    expect(run([base, config]).code).toBe(0);
    expect(fs.readdirSync(path.join(base, "config")).sort()).toEqual(["..doubledot", ".dotfile", "git", "newtool", "opencode"]);
    expect(fs.readdirSync(path.join(base, "config", "opencode"))).toEqual([]);
    expect(fs.readdirSync(path.join(base, "home"))).toEqual([]);
  });

  it("reads the real config home from $XDG_CONFIG_HOME when it is absolute, else $HOME/.config, as opencode does", () => {
    const xdg = path.join(tmp, "xdg");
    fs.mkdirSync(path.join(xdg, "only-in-xdg"), { recursive: true });
    expect(run([base], { XDG_CONFIG_HOME: xdg }).code).toBe(0);
    expect(fs.readdirSync(path.join(base, "config")).sort()).toEqual(["only-in-xdg", "opencode"]);

    // A relative value counts as unset.
    const home = path.join(tmp, "home-dir");
    fs.mkdirSync(path.join(home, ".config", "from-home"), { recursive: true });
    expect(run([base], { XDG_CONFIG_HOME: "relative/dir", HOME: home }).code).toBe(0);
    expect(fs.readdirSync(path.join(base, "config")).sort()).toEqual(["from-home", "opencode"]);
  });

  it("makes only the empty opencode folder when the host has no config home yet", () => {
    expect(run([base], { HOME: path.join(tmp, "nobody") }).code).toBe(0);
    expect(fs.readdirSync(path.join(base, "config"))).toEqual(["opencode"]);
  });

  it("refuses a base that is a link, and a base that is a file, before writing anything", () => {
    const target = path.join(tmp, "elsewhere");
    fs.mkdirSync(target, { mode: 0o700 });
    fs.symlinkSync(target, base);
    const linked = run([base, config]);
    expect(linked.code).toBe(1);
    expect(linked.stderr).toContain("is a symbolic link");
    expect(fs.readdirSync(target)).toEqual([]);

    fs.unlinkSync(base);
    fs.writeFileSync(base, "x");
    const file = run([base, config]);
    expect(file.code).toBe(1);
    expect(file.stderr).toContain("is not a plain folder");
  });

  it.each([0o777, 0o755, 0o750, 0o705])("refuses a base open to other users (mode %o) and writes nothing in it", (open) => {
    fs.mkdirSync(base, { mode: 0o700 });
    fs.chmodSync(base, open);
    const res = run([base, config]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("open to other users (its mode must be 0700)");
    expect(fs.readdirSync(base)).toEqual([]);
    expect(res.stdout).toBe("");
  });

  it.skipIf(typeof process.getuid === "function" && process.getuid() === 0)("refuses a base that belongs to another user", () => {
    // `/usr` exists and is not ours: the check is on the owner, before anything is made in it.
    const res = run(["/usr", config]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("belongs to another user");
    expect(res.stdout).toBe("");
  });

  it("is not fooled by an entry named like the opencode folder under another case or a link of that name in the real config", () => {
    fs.symlinkSync(path.join(config, "opencode"), path.join(config, "OpenCode"));
    expect(run([base, config]).code).toBe(0);
    // Only the exact name is replaced: a differently spelled entry is the agent's tools' to read, as it is locally.
    expect(fs.readdirSync(path.join(base, "config")).sort()).toEqual(["..doubledot", ".dotfile", "OpenCode", "gh", "git", "opencode"]);
    expect(fs.readdirSync(path.join(base, "config", "opencode"))).toEqual([]);
  });
});

describe("parsing what the script printed", () => {
  it("reads the three paths, and none at all unless every one is an absolute path", () => {
    expect(parseScopedOpencodeDirs("config_home=/b/config\nopencode_home=/b/home\nreal_base=/b\n")).toEqual({ configHome: "/b/config", home: "/b/home", realBase: "/b" });
    expect(parseScopedOpencodeDirs("config_home=/b/config\nopencode_home=/b/home\n")).toBeUndefined();
    expect(parseScopedOpencodeDirs("config_home=relative\nopencode_home=/b/home\nreal_base=/b\n")).toBeUndefined();
    expect(parseScopedOpencodeDirs("")).toBeUndefined();
  });

  it("names the base folder inside the session's home", () => {
    expect(scopedOpencodeBaseDir("/home/u/.stage/sessions/s1__opencode")).toBe("/home/u/.stage/sessions/s1__opencode/scoped-opencode");
  });
});
