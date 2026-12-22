import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NAMES } from "../shared/codename.js";
import { compareVersions, opencodeMajor } from "./opencode-version.js";
import { scopedOpencodePlatformProblem } from "../shared/scoped-engines.js";

/**
 * What a department-scoped opencode session is confined with. Pure pieces and a small directory builder,
 * shared by the local server (opencode-server.ts) and, later, the remote one, so the two cannot disagree.
 *
 * opencode loads configuration and instructions from more places than Hundredfold owns: the system
 * directory, the config home, the home directory's `.claude` and `.agents`, and every ancestor of its
 * working directory (verified against the loader of OpenCode 2.0.32 and of 2.6.6). A department's stage directory sits
 * beside the company's files, so none of that may be discovered. A scoped server therefore
 *
 *  - is given the stage directory's `CLAUDE.md` and skills by absolute path, through its staged config,
 *    never by discovery (`scopedOpencodeConfig`);
 *  - starts with discovery switched off, a config home that holds nothing of the operator's opencode
 *    configuration, and an empty opencode home (`scopedOpencodeEnv`, `ensureScopedOpencodeDirs`);
 *  - is read back before each message it is sent, and refused if it loaded anything outside the
 *    department's set (opencode-scoped-readback.ts).
 *
 * The switches are an environment of the loader's own, not a boundary Hundredfold owns, which is why the
 * read-back exists; what it cannot read rests on the version floor below.
 */

/** The oldest OpenCode 2 release the confinement was verified on: its loader's discovery rules and switches. Also checked on 2.6.6. */
export const SCOPED_OPENCODE_MIN_VERSION = "2.0.32";

/** The skills OpenCode ships inside itself: two on 2.0.32, and `browser` as well on 2.6.6. They are not the company's. */
export const SCOPED_OPENCODE_BUILTIN_SKILLS: readonly string[] = ["opencode", "report", "browser"];

/** Why a binary of this version may not serve a department-scoped session, or undefined when it may. */
export function scopedOpencodeVersionProblem(version: string | undefined): string | undefined {
  const need = `a department-scoped opencode session needs OpenCode 2 ${SCOPED_OPENCODE_MIN_VERSION} or newer, the release its confinement was verified on`;
  if (!version) return `the opencode binary did not report its version, and ${need}`;
  const major = opencodeMajor(version);
  if (major === undefined || major < 2) return `opencode ${version} is a 1.x release, and ${need}`;
  const order = compareVersions(version, SCOPED_OPENCODE_MIN_VERSION);
  // `compareVersions` drops a suffix; a pre-release of the floor itself comes before the release that was verified.
  // Build metadata (`+…`) is not a pre-release.
  const preRelease = version.split("+")[0]!.includes("-");
  if (order < 0 || (order === 0 && preRelease)) return `opencode ${version} is older than ${SCOPED_OPENCODE_MIN_VERSION}, and ${need}`;
  return undefined;
}

export { SCOPED_OPENCODE_MODE_PROBLEM } from "../shared/scoped-engines.js";

/**
 * What a local opencode server needs to know to serve a department-scoped session: the department, its stage directory as
 * the engine sees it (the realpath), and the skills its definition lists. The department is the session's own derivation
 * (its binding, else its employee's department), the same one its cwd and turn gate use (opencode-scoped-session.ts).
 */
export interface OpencodeScopedSpec {
  department: string;
  stageDir: string;
  skills: string[];
}

/** What the staged server config adds for a scoped session: the stage directory's own files, by absolute path, and which skills the model may have. */
export interface ScopedOpencodeConfig {
  instructions: string[];
  /** Absent when the department lists no skill. */
  skills?: string[];
  /** Every skill denied, then the department's and opencode's own allowed: the last rule that matches wins. */
  permissions: Array<{ action: "skill"; resource: string; effect: "deny" | "allow" }>;
}

/**
 * The names opencode knows the skills under `dir` by: that of each folder holding a `SKILL.md`, `dir` included. A
 * skill nested inside a listed one has a name of its own.
 */
function skillNamesUnder(dir: string, depth = 4): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (entry.name === "SKILL.md") return [path.basename(dir)];
    return entry.isDirectory() && depth > 0 ? skillNamesUnder(path.join(dir, entry.name), depth - 1) : [];
  });
}

/**
 * The stage directory's `CLAUDE.md` and skills folder, named for `instructions` and `skills` in the staged config, and
 * the rules that keep every other skill from the model. The read-back runs between messages, and 2.6 takes skills whenever
 * they arrive (from an MCP server, or the signed-in organisation); a rule holds in the middle of a turn too.
 * `stagedSkills` is every skill name the stage holds, for a stage on another host; one here is read.
 */
export function scopedOpencodeConfig(
  realStageDir: string,
  allowedSkills: readonly string[],
  stagedSkills: readonly string[] = allowedSkills.flatMap((name) => skillNamesUnder(path.join(realStageDir, ".claude", "skills", name))),
): ScopedOpencodeConfig {
  const names = new Set([...SCOPED_OPENCODE_BUILTIN_SKILLS, ...allowedSkills, ...stagedSkills]);
  return {
    instructions: [path.join(realStageDir, "CLAUDE.md")],
    ...(allowedSkills.length > 0 ? { skills: [path.join(realStageDir, ".claude", "skills")] } : {}),
    permissions: [
      { action: "skill", resource: "*", effect: "deny" },
      ...[...names].map((resource) => ({ action: "skill" as const, resource, effect: "allow" as const })),
    ],
  };
}

/** The per-session folders a scoped server's environment points at. */
export interface ScopedOpencodeDirs {
  /** `XDG_CONFIG_HOME`: a link farm of the real config home, with an empty `opencode` folder. */
  configHome: string;
  /** `OPENCODE_TEST_HOME`: opencode's home, empty. */
  home: string;
}

/** The environment variables a scoped session must not inherit: the operator's other ways of giving opencode configuration. A remote one names them again to be sure: its login environment is cut to the scoped allow-list first, which none of them is on. */
export const SCOPED_DROPPED_CONFIG_ENV = [
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CLI_CONFIG_CONTENT",
  "OPENCODE_PERMISSION",
  "OPENCODE_DISABLE_CLAUDE_CODE_SKILLS",
] as const;

/**
 * `base` as a scoped opencode process should have it: the inherited configuration inputs dropped, discovery of project
 * configuration and of Claude's files switched off, and the config home and opencode's home pointed at the session's own
 * folders. `HOME` and `XDG_DATA_HOME` are left as `base` has them: `git`, `gh` and `ssh` in the agent's shell need the
 * first, and opencode's sign-ins and database live under the second (shared, as Claude's login is for a scoped Claude
 * session). Hundredfold's own `OPENCODE_CONFIG_CONTENT` is set by the caller after this, from no inherited value.
 */
export function scopedOpencodeEnv(base: Readonly<Record<string, string>>, dirs: ScopedOpencodeDirs): Record<string, string> {
  const env: Record<string, string> = { ...base };
  for (const name of SCOPED_DROPPED_CONFIG_ENV) delete env[name];
  return {
    ...env,
    // OpenCode 2.0.32 reads `OPENCODE_CONFIG_PROJECT_DISABLE ?? OPENCODE_DISABLE_PROJECT_CONFIG`: whichever is set first wins,
    // so an inherited `OPENCODE_CONFIG_PROJECT_DISABLE=0` (or an empty one) would defeat the older name. Both are set.
    OPENCODE_CONFIG_PROJECT_DISABLE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    XDG_CONFIG_HOME: dirs.configHome,
    OPENCODE_TEST_HOME: dirs.home,
  };
}

/**
 * The folder a scoped server's configuration home is linked from: `XDG_CONFIG_HOME` as `env` has it, else `~/.config`
 * (what opencode itself reads). An empty or relative value counts as unset, as it does for opencode.
 */
export function realConfigHome(env: NodeJS.ProcessEnv = process.env): string {
  const set = env.XDG_CONFIG_HOME;
  if (set && path.isAbsolute(set)) return set;
  return path.join(env.HOME || os.homedir(), ".config");
}

/**
 * Rebuild `farm` as a link farm of `realConfig`: every entry linked, except `opencode`, which is an empty real folder. The
 * agent's own tools (`git`, `gh` and the like) keep the configuration they read from the config home, and opencode finds
 * none of the operator's: no `opencode.json`, `AGENTS.md`, agents, commands, plugins or skills of theirs. Always
 * rebuilt from nothing, so a link added or dropped in the real folder follows at the next server start.
 */
export function buildScopedConfigFarm(realConfig: string, farm: string): void {
  fs.rmSync(farm, { recursive: true, force: true });
  fs.mkdirSync(farm, { recursive: true, mode: 0o700 });
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(realConfig);
  } catch {
    // No config home yet: the farm is only the empty opencode folder.
  }
  for (const name of entries) {
    if (name === "opencode") continue;
    try {
      fs.symlinkSync(path.join(realConfig, name), path.join(farm, name));
    } catch {
      // An entry that cannot be linked is one the agent's tools lack; the server does not depend on it.
    }
  }
  fs.mkdirSync(path.join(farm, "opencode"), { mode: 0o700 });
}

function root(): string {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  return path.join(os.tmpdir(), `${NAMES.codename}-scoped-opencode-${uid}`);
}

function safe(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_.-]/g, "_");
}

/** The session's folders, whether or not they have been made: outside the instance home and the stage directory, where nothing of the company's is loaded from them. */
export function scopedOpencodeDirsPath(sessionId: string): string {
  let base = root();
  try {
    base = fs.realpathSync(base);
  } catch {
    // Not made yet.
  }
  return path.join(base, safe(sessionId));
}

/**
 * Make the folder every scoped session's folders live under, or refuse it. It sits in the shared temporary folder at a name
 * anyone can predict, so a folder another user made there first (or a link to one) would let them place files the server
 * reads as its own configuration. It must be a real folder, ours, and closed to everyone else.
 */
function ensureScopedRoot(): void {
  // The mode check below is POSIX's; on Windows say why this cannot run rather than fail it.
  const platform = scopedOpencodePlatformProblem();
  if (platform) throw new Error(platform);
  const dir = root();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const info = fs.lstatSync(dir);
  if (!info.isDirectory()) throw new Error(`${dir} is not a plain folder`);
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) throw new Error(`${dir} belongs to another user`);
  if ((info.mode & 0o077) !== 0) throw new Error(`${dir} is open to other users (its mode must be 0700)`);
}

/** Make the session's folders and rebuild its config farm (see {@link buildScopedConfigFarm}); `realConfig` is the home's real config folder. */
export function ensureScopedOpencodeDirs(sessionId: string, realConfig: string = realConfigHome()): ScopedOpencodeDirs {
  ensureScopedRoot();
  const base = scopedOpencodeDirsPath(sessionId);
  const dirs = { configHome: path.join(base, "config"), home: path.join(base, "home") };
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  buildScopedConfigFarm(realConfig, dirs.configHome);
  fs.rmSync(dirs.home, { recursive: true, force: true });
  fs.mkdirSync(dirs.home, { mode: 0o700 });
  return dirs;
}

/** Take the session's folders away, with the session or its server. */
export function removeScopedOpencodeDirs(sessionId: string): void {
  fs.rmSync(scopedOpencodeDirsPath(sessionId), { recursive: true, force: true });
}
