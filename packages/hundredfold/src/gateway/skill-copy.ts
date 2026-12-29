import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { SKILLS_DIR } from "../shared/paths.js";
import { isShippedSkill } from "./shipped-skills.js";
import { resolveSkillFile, type SkillUpdateResult } from "./skills.js";
import { syncSkillSymlinks } from "./watcher.js";

/** Lowercase words joined by hyphens: a name every engine takes, and one that cannot collide by case. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_LENGTH = 64;

type CopyResult =
  | { ok: true; content: string }
  | Extract<SkillUpdateResult, { ok: false }>
  | { ok: false; status: 409; error: string };

/** Make an editable skill of the operator's own from `source`: every regular file, under a new name. */
export function copySkill(source: string, name: unknown): CopyResult {
  if (typeof name !== "string" || name.length > MAX_NAME_LENGTH || !SKILL_NAME.test(name)) {
    return { ok: false, status: 400, error: `name must be lowercase letters, digits and single hyphens, ${MAX_NAME_LENGTH} at most` };
  }
  const from = resolveSkillFile(source);
  if (!from.ok) return from;
  if (isShippedSkill(name)) return { ok: false, status: 409, error: `"${name}" is the name of a skill that ships with Hundredfold` };

  const destination = path.join(SKILLS_DIR, name);
  try {
    // Claims the name: an existing skill, file or link of that name is never written into.
    fs.mkdirSync(destination);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return { ok: false, status: 409, error: `A skill named "${name}" already exists` };
  }
  try {
    const content = renamed(fs.readFileSync(from.path, "utf-8"), name);
    fs.cpSync(path.dirname(from.path), destination, { recursive: true, filter: (file) => !fs.lstatSync(file).isSymbolicLink() });
    fs.writeFileSync(path.join(destination, "SKILL.md"), content, "utf-8");
    syncSkillSymlinks();
    return { ok: true, content };
  } catch (err) {
    fs.rmSync(destination, { recursive: true, force: true });
    throw err;
  }
}

/** The same document under `name`. A document with no usable frontmatter gets the two fields a save asks for. */
function renamed(content: string, name: string): string {
  const match = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---/);
  const fields = match ? readFields(match[1]) : null;
  if (!match || !fields) return `---\nname: ${name}\ndescription: A copy of another skill.\n---\n\n${content}`;
  const block = yaml.dump({ ...fields, name }, { lineWidth: -1 }).trimEnd();
  return `---\n${block}${content.slice(match[0].length - "\n---".length)}`;
}

function readFields(block: string): Record<string, unknown> | null {
  try {
    const parsed = yaml.load(block);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
