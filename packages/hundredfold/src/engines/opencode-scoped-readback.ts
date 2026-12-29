import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { record, str } from "./opencode-v2-events.js";
import { v2Request, type V2Endpoint } from "./opencode-v2-api.js";
import { SCOPED_OPENCODE_BUILTIN_SKILLS } from "./opencode-scoped.js";

/**
 * The read-back of a department-scoped opencode server (the analogue of the held sessions' read-back in
 * opencode-held.ts). A switch in the loader's environment and a config file are not a boundary Hundredfold owns, so before
 * each message to a scoped server the gateway asks it what it loaded and refuses it, failing closed, when anything is outside
 * the department's set. An answer that cannot be read is a refusal too. A held session's server is read back the same way,
 * against what the gateway staged for it (opencode-held.ts).
 *
 * Read back (routes of OpenCode 2.0.32 and 2.6.6):
 *  - `GET /api/mcp`: the MCP servers it knows, which must all be in the staged set;
 *  - `GET /api/skill`: every skill, which must be one of the department's staged skills (by folder and by path), one of
 *    those built into the binary, or one an MCP server of the staged set offers (2.6 takes those whenever the server
 *    answers; the staged rules deny them to the model, see `scopedOpencodeConfig`);
 *  - `GET /api/config`: every configuration source it loaded (a document or a folder), which must be the staged file, the
 *    session's empty config folder or Hundredfold's inline deny rules, so nothing from the system folder, the operator's
 *    config home, any ancestor of the stage directory or (2.6) the signed-in Console organisation loaded. An organisation
 *    is listed as a document with no path, an empty one too, so its instructions, which no route reports, are seen by it;
 *  - `GET /api/plugin`: every plugin that is not built in, which must be one Hundredfold staged.
 *
 * Not readable (the server has no route for it): the instruction files it put in the model's prompt. They rest on the
 * discovery switches, the empty config home and opencode home, and the version floor (SCOPED_OPENCODE_MIN_VERSION), and are
 * checked against the real binary by the live probe.
 */

/** What a scoped or held server is allowed to have loaded. */
export interface ScopedReadbackExpectation {
  /** Whose set this is, for the words of a refusal: a department's (the default), or what the gateway gave a held session. */
  held?: boolean;
  /** The MCP server names the staged config carries. */
  mcp: readonly string[];
  /** The stage directory's skills folder, as the staged config names it. */
  skillsDir: string;
  /** The department's skills. */
  skills: readonly string[];
  /** The configuration sources that may appear: the staged config file and the session's empty `opencode` config folder. */
  configSources: readonly string[];
  /** The plugin entries Hundredfold staged (`file:<dir>`), whose installed copies may appear as plugins. */
  plugins: readonly string[];
  /**
   * How a skill's path is resolved to the place it really is, to hold a link inside the skills folder to the folder (default: this
   * machine's filesystem). A server on another host reports paths this machine's filesystem knows nothing of, so its caller
   * passes the identity: the host's copy is the stage sync's own, which writes no link.
   */
  resolvePath?: (file: string) => string;
}

/** The routes' answers, as parsed. */
export interface ScopedReadback {
  mcp: unknown;
  skills: unknown;
  config: unknown;
  plugins: unknown;
}

/** Where a built-in skill says it is: under `/builtin/` on 2.0.32, and at `skill://<id>/SKILL.md` on 2.6.6. */
// An id with a colon is an MCP server's skill (`server:name`), never one of the binary's own.
const isBuiltinSkillPath = (file: string, id: string): boolean => file.startsWith("/builtin/") || (!id.includes(":") && file === `skill://${id}/SKILL.md`);

function entries(body: unknown): Array<Record<string, unknown>> | undefined {
  return Array.isArray(body) ? body.map((entry) => record(entry) ?? {}) : undefined;
}

function within(dir: string, file: string): boolean {
  const relative = path.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function realpathOr(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
}

/** How a refusal speaks of something outside the set. */
const unlisted = (expect: ScopedReadbackExpectation): string => (expect.held ? "which the gateway did not give it" : "which the department does not list");

function mcpViolations(body: unknown, expect: ScopedReadbackExpectation): string[] {
  const list = entries(body);
  if (!list) return ["its MCP servers could not be read"];
  return list.map((entry) => str(entry.name) ?? "(unnamed)").filter((name) => !expect.mcp.includes(name)).map((name) => `it loaded the MCP server "${name}", ${unlisted(expect)}`);
}

/**
 * The department skill folder a skill's path is in, or undefined. opencode reports a skill by the path it found it at: a folder in
 * the stage's skills folder that is a link to somewhere else reads as inside it, so the file's real location is held to the
 * folder too (a path that does not exist is judged as given).
 */
function stagedSkillFolder(skillsDir: string, file: string, resolve: (file: string) => string = realpathOr): string | undefined {
  if (!within(skillsDir, file) || !within(skillsDir, resolve(file))) return undefined;
  return path.relative(skillsDir, file).split(path.sep)[0];
}

/** A skill offered by an MCP server the department has: `server:name`, at a URI of the server's and not at a file. */
const isAllowedMcpSkill = (file: string, id: string, expect: ScopedReadbackExpectation): boolean => file.startsWith("skill://") && expect.mcp.some((server) => id.startsWith(`${server}:`));

function skillViolation(entry: Record<string, unknown>, expect: ScopedReadbackExpectation): string | undefined {
  const id = str(entry.id) ?? str(entry.name) ?? "(unnamed)";
  const file = str(entry.path) ?? "";
  if (isAllowedMcpSkill(file, id, expect)) return undefined;
  if (isBuiltinSkillPath(file, id)) {
    return SCOPED_OPENCODE_BUILTIN_SKILLS.includes(id) ? undefined : `it loaded the built-in skill "${id}", which is not one of opencode's own`;
  }
  const folder = stagedSkillFolder(expect.skillsDir, file, expect.resolvePath);
  return folder !== undefined && expect.skills.includes(folder) ? undefined : `it loaded the skill "${id}" from ${file || "an unknown place"}, ${unlisted(expect)}`;
}

function skillViolations(body: unknown, expect: ScopedReadbackExpectation): string[] {
  const list = entries(body);
  if (!list) return ["its skills could not be read"];
  return list.flatMap((entry) => skillViolation(entry, expect) ?? []);
}

/**
 * Hundredfold's own inline configuration (`OPENCODE_CONFIG_CONTENT`, which denies opencode's subagent tool) is listed as a
 * document with no path. It is accepted only as what it is: permission rules, every one a deny. Anything else with no path
 * is configuration the gateway did not give the server.
 */
function isInlineDenyConfig(entry: Record<string, unknown>): boolean {
  if (str(entry.path) !== undefined || str(entry.type) !== "document") return false;
  const info = record(entry.info);
  if (!info || Object.keys(info).some((key) => key !== "permission" && key !== "permissions")) return false;
  // A document with no rule at all (`{}`, `permission: "allow"`) is not Hundredfold's: at least one rule, every one a deny.
  const rules = Array.isArray(info.permissions) ? info.permissions.map((rule) => record(rule)?.effect) : [];
  const map = record(info.permission);
  const effects = [...rules, ...Object.values(map ?? {})];
  return effects.length > 0 && effects.every((effect) => effect === "deny");
}

/** A source with no path, by its settings' names only: their values can hold a key or a header, and a refusal is shown in the chat. */
function describePathless(entry: Record<string, unknown>): string {
  const names = Object.keys(record(entry.info) ?? {});
  return `a configuration with no path (a signed-in OpenCode Console organisation adds one), ${names.length > 0 ? `which sets: ${names.join(", ").slice(0, 200)}` : "which is empty"}`;
}

function configViolations(body: unknown, expect: ScopedReadbackExpectation): string[] {
  const list = entries(body);
  if (!list) return ["its configuration sources could not be read"];
  return list
    .filter((entry) => !expect.configSources.includes(str(entry.path) ?? "") && !isInlineDenyConfig(entry))
    .map((entry) => (str(entry.path) ? `it loaded configuration from ${str(entry.path)}` : `it loaded ${describePathless(entry)}`));
}

/** Plugins that are not built in and not staged by Hundredfold. A staged plugin is told by its source's target, exactly. */
function pluginViolations(body: unknown, expect: ScopedReadbackExpectation): string[] {
  const list = entries(body);
  if (!list) return ["its plugins could not be read"];
  return list
    .filter((entry) => str(record(entry.source)?.type) !== "builtin")
    .map((entry) => ({ id: str(entry.id) ?? "(unnamed)", source: record(entry.source) }))
    .filter(({ id, source }) => !pluginStaged(id, source, expect))
    .map(({ id }) => `it loaded the plugin "${id}", which Hundredfold did not stage`);
}

/** A plugin location without its `file:` or `file://` prefix, so the staged entry and the server's report of it compare. */
function pluginLocation(value: string): string {
  return value.replace(/^file:(\/\/)?/, "");
}

/** Staged only when the source's target is exactly a staged entry (with or without `file:`): the id and a name's suffix prove nothing. */
function pluginStaged(_id: string, source: Record<string, unknown> | undefined, expect: ScopedReadbackExpectation): boolean {
  const target = str(source?.target);
  if (!target) return false;
  return expect.plugins.some((entry) => pluginLocation(entry) === pluginLocation(target));
}

/** Everything in `read` that is outside the department's set, as sentences: empty when the server loaded nothing it should not have. */
export function scopedReadbackViolations(read: ScopedReadback, expect: ScopedReadbackExpectation): string[] {
  return [
    ...mcpViolations(read.mcp, expect),
    ...skillViolations(read.skills, expect),
    ...configViolations(read.config, expect),
    ...pluginViolations(read.plugins, expect),
  ];
}

/** Why a server may not be used: what it loaded, or (`unread`) that it did not say, which a fresh server may. */
export interface ScopedReadbackFault {
  reason: string;
  unread: boolean;
}

/**
 * Ask the server what it loaded and say why it may not be used, or undefined when it holds to the department's set. Throws
 * nothing: a server that did not answer may not be used either.
 */
export async function readBackScopedOpencode(server: V2Endpoint, expect: ScopedReadbackExpectation): Promise<ScopedReadbackFault | undefined> {
  try {
    const [mcp, skills, config, plugins] = await Promise.all(["/api/mcp", "/api/skill", "/api/config", "/api/plugin"].map((route) => v2Request(server, "GET", route)));
    const violations = scopedReadbackViolations({ mcp, skills, config, plugins }, expect);
    const outside = expect.held ? "it loaded something the gateway did not give it" : "it loaded something outside the department's set";
    return violations.length > 0 ? { reason: `${outside}: ${violations.join("; ")}`, unread: false } : undefined;
  } catch (err) {
    logger.warn(`${expect.held ? "Held" : "Scoped"} opencode server: what it loaded could not be read back: ${err instanceof Error ? err.message : String(err)}`);
    return { reason: "what it has loaded could not be read back", unread: true };
  }
}
