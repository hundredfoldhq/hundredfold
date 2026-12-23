import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { hooksProblems, type BoardHookConfig } from "../shared/board-hooks-config.js";
import { parseConfig } from "../shared/config.js";
import { patchedConfigText } from "../shared/config-document.js";
import { parseConfigYaml } from "../shared/config-yaml.js";

/** A team's board hooks: `hooks.yaml` in its folder, written as they would be under `hooks` in config.yaml. */
export function readTeamHooks(file: string): BoardHookConfig[] {
  return fs.existsSync(file) ? parseConfigYaml(fs.readFileSync(file, "utf-8")) as BoardHookConfig[] : [];
}

type Mapping = Record<string, unknown>;

function hookList(config: Mapping): unknown[] {
  const hooks = config.hooks ?? [];
  // The gateway runs none of them then, and adding to it would mean rewriting what the person wrote.
  if (!Array.isArray(hooks)) throw new Error("hooks in config.yaml is not a list. Fix the file, then add the team again");
  return hooks;
}

/** The names of the hooks this config.yaml has, whether or not they work. */
export function hookNamesIn(text: string): Set<unknown> {
  return new Set(hookList(parseConfigYaml(text) as Mapping).map((hook) => (hook as Mapping | null)?.name));
}

/** Every comment in the file, in order. A `#` inside a value is not one: the lexer hands a value over right after a marker. */
function commentsIn(text: string): string[] {
  const tokens = [...new YAML.Lexer().lex(text)];
  return tokens.filter((token, index) => token.startsWith("#") && tokens[index - 1] !== "\u001f").map((token) => token.trimEnd());
}

/**
 * config.yaml with `added` at the end of its hooks and every comment, reference and other setting still there. The result is
 * read back the way the gateway loads it before anybody saves it: if anything else came out different, there is no result.
 */
export function withHooks(text: string, added: BoardHookConfig[]): string {
  const before = parseConfigYaml(text) as Mapping;
  const present = hookList(before);
  const entries = present.length === 0
    ? [{ path: ["hooks"], value: added }]
    : added.map((hook, index) => ({ path: ["hooks", present.length + index], value: hook }));
  const next = patchedConfigText(text, entries).text;
  const expected = { ...before, hooks: [...present, ...added] };
  const same = isDeepStrictEqual(parseConfigYaml(next), expected) && isDeepStrictEqual(commentsIn(next), commentsIn(text));
  if (!same || hooksProblems(added).length > 0) {
    throw new Error("The team's board hooks could not be added to config.yaml without changing something else in it");
  }
  parseConfig(next);
  return next;
}
