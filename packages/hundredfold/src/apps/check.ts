import fs from "node:fs";
import path from "node:path";
import { buildApp, type BuildProblem, type BuiltApp } from "./build.js";
import type { AppDescription } from "./describe.js";
import { APP_ID_PATTERN, ENTRY_FILES, validateAppId } from "./discovery.js";
import { APPS_DIR } from "./paths.js";

/**
 * `hundredfold app check <path-or-id>`: compile both halves and say what the app is, without enabling it or running its
 * code. Type-checking and linting join it later; this version says so rather than letting a pass read as a full one.
 */

export interface CheckOptions {
  json?: boolean;
}

export interface CheckResult {
  /** 0 clean, 1 the app does not load, 2 nothing to check. */
  exitCode: 0 | 1 | 2;
  output: string;
}

const LOAD_RULE = "hundredfold-app/load";
const EXPORT_ORDER = ["default", "Panel", "server", "search", "commands", "webhooks", "background", "settings", "skill", "meta"];

function resolveFolder(pathOrId: string): string | null {
  const asPath = path.resolve(pathOrId);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isDirectory()) return asPath;
  return APP_ID_PATTERN.test(pathOrId) && fs.existsSync(path.join(APPS_DIR, pathOrId)) ? path.join(APPS_DIR, pathOrId) : null;
}

/** `default, Panel, server(6), search, commands(1), ...`: the contract's order, then the shared handles by name. */
function exportsLine(app: BuiltApp): string {
  const counts: Record<string, number> = {
    server: app.description.functions.filter((fn) => !fn.internal).length,
    commands: app.description.commands.length,
    webhooks: app.description.webhooks.length,
    settings: Object.keys(app.description.settings ?? {}).length,
  };
  const known = EXPORT_ORDER.filter((name) => app.exports.includes(name));
  const others = app.exports.filter((name) => !EXPORT_ORDER.includes(name)).sort();
  return [...known, ...others].map((name) => (name in counts ? `${name}(${counts[name]})` : name)).join(", ");
}

function withHelp(head: string, help: string): string {
  return help ? `${head}  ${help}` : head;
}

function functionLines(description: AppDescription): string[] {
  return description.functions.flatMap((fn) => [
    withHelp(`function ${fn.name}${fn.internal ? " (internal)" : ""}`, fn.help),
    ...(fn.input ? [`  input: ${fn.input}`] : []),
  ]);
}

function descriptionLines(app: BuiltApp): string[] {
  const { description } = app;
  const skill = description.skill?.trim().split("\n")[0];
  return [
    `app: ${description.meta.name ?? app.id} ${description.meta.version ?? ""}`.trimEnd(),
    ...functionLines(description),
    ...description.shared.map((handle) => `shared ${handle.key} (${handle.kind}) as ${handle.export}`),
    ...description.webhooks.map((hook) => withHelp(`webhook ${hook.name}`, hook.help)),
    ...description.commands.map((command) => `command ${command.id}  ${command.title}`),
    ...Object.entries(description.settings ?? {}).map(([key, spec]) => `setting ${key} (${String(spec.type ?? "?")})`),
    ...(skill ? [`skill: ${skill}`] : []),
  ];
}

function failure(problem: BuildProblem, json: boolean): CheckResult {
  const { file, line, column, reason } = problem;
  if (json) return { exitCode: 1, output: JSON.stringify({ ok: false, errors: [{ file, line, column, rule: LOAD_RULE, message: reason }], exports: [] }, null, 2) };
  const at = line === undefined ? file : `${file}:${line}:${column ?? 0}`;
  return { exitCode: 1, output: `${at}  error  ${LOAD_RULE}  ${reason}\n1 error` };
}

function success(app: BuiltApp, json: boolean): CheckResult {
  if (json) return { exitCode: 0, output: JSON.stringify({ ok: true, errors: [], exports: exportsLine(app).split(", "), description: app.description, skipped: ["type-check", "lint"] }, null, 2) };
  return { exitCode: 0, output: [`exports: ${exportsLine(app)}`, ...descriptionLines(app), "note: type-check and lint are not part of this check yet", "0 errors"].join("\n") };
}

export async function runAppCheck(pathOrId: string, options: CheckOptions = {}): Promise<CheckResult> {
  const json = options.json === true;
  const folder = resolveFolder(pathOrId);
  if (!folder) return { exitCode: 2, output: `${pathOrId}: no such app folder` };
  const dir = fs.realpathSync(folder);
  const entryName = ENTRY_FILES.find((name) => fs.existsSync(path.join(dir, name)));
  if (!entryName) return { exitCode: 2, output: `${pathOrId}: no entry file (${ENTRY_FILES.join(", ")})` };

  // The folder's name is the id once installed, so a name the id rules refuse is a load error here as it is there. A
  // linked folder goes by the link's name, as in discovery, not by the name of the folder it points at.
  const id = path.basename(folder);
  const idProblem = validateAppId(id);
  if (idProblem) return failure({ file: id, reason: idProblem }, json);

  const outcome = await buildApp({ id, dir, entry: path.join(dir, entryName) });
  return outcome.ok ? success(outcome.app, json) : failure(outcome.problem, json);
}
