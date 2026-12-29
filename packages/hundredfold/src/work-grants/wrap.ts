/**
 * Which commands are heavy, and the line that runs one through a grant.
 *
 * Pure, and used three ways: the gateway's Claude hook and the OpenCode plugin
 * rewrite a line with {@link wrap}, and `grant run` sizes a request from the
 * same rules with {@link heavyRulesIn} and {@link heavyRuleFor}.
 */
import { neverEnds } from "./endless.js";
import { grantAt } from "./grant-line.js";
import { fileName, withoutLauncher, withoutManagerOptions } from "./launchers.js";
import { ASSIGNMENT, hasRecursiveGlob, joinsOnlyByAndOrPipe, readShellLine, shellQuoteWord } from "./shell-line.js";

import type { HeavyRule } from "./heavy-defaults.js";

export type { HeavyRule } from "./heavy-defaults.js";

/** Shell builtins that share a name with a command: as typed, they are never heavy. */
const BUILTINS: ReadonlySet<string> = new Set(["test", "[", "time"]);
/** An invocation that only asks a tool about itself is not a run of it. `-v` is left out: it is often "verbose". */
const ABOUT_ITSELF = /^(?:--help|--version|-h|help|version)$/;

/** The rule with the most words that `words` begins with, its program compared by file name. */
function longestMatch(words: readonly string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  if (words.length === 0) return undefined;
  let best: { rule: HeavyRule; length: number } | undefined;
  for (const rule of rules) {
    const wanted = rule.match.trim().split(/\s+/);
    const starts = wanted.every((word, i) => (i === 0 ? fileName(words[0]!) === word : words[i] === word));
    if (!starts || (best && best.length >= wanted.length)) continue;
    if (words.length === wanted.length + 1 && ABOUT_ITSELF.test(words[wanted.length]!)) continue;
    best = { rule, length: wanted.length };
  }
  return best?.rule;
}

/** The longest match of one command, as typed or with its package manager's options skipped. */
function matchCommand(command: string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  return longestMatch(command, rules) ?? longestMatch(withoutManagerOptions(command), rules);
}

/** The rule one command, as its words, falls under. */
export function heavyRuleFor(words: readonly string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  let command: string[] | null = first < 0 ? [] : words.slice(first);
  if (command.length === 0) return undefined;
  if (!BUILTINS.has(command[0]!)) {
    const typed = matchCommand(command, rules);
    if (typed) return typed;
  }
  let skipped = false;
  for (let inner = withoutLauncher(withoutManagerOptions(command)); inner; inner = withoutLauncher(withoutManagerOptions(inner))) {
    command = inner;
    skipped = true;
  }
  return skipped && command.length > 0 ? matchCommand(command, rules) : undefined;
}

/** The rules the commands of a shell line fall under: none for a line that cannot be read. */
export function heavyRulesIn(line: string, rules: readonly HeavyRule[]): HeavyRule[] {
  return (readShellLine(line) ?? []).flatMap((words) => heavyRuleFor(words, rules) ?? []);
}

/** `cd <directory> &&` at the very start, the directory one word however it is quoted. */
const LEADING_CD = /^\s*cd[ \t]+(?:[^\s;&|<>()'"`\\-]|\\.|'[^']*'|"(?:[^"\\`]|\\.)*")(?:[^\s;&|<>()'"`\\]|\\.|'[^']*'|"(?:[^"\\`]|\\.)*")*[ \t]*&&\s*/;

/** Whether one of a command's words moves the shell. */
function changesDirectory(words: readonly string[]): boolean {
  const command = words.filter((word) => !ASSIGNMENT.test(word));
  return command[command[0] === "command" || command[0] === "builtin" ? 1 : 0] === "cd";
}

/**
 * `line` as the part the agent's own shell keeps and the part to run through the grant. A shell keeps its
 * directory between commands, so a leading `cd` stays in front; null when the line moves it anywhere else, or when
 * anything after `;`, `||` or a new line would then be skipped with a `cd` that fails.
 */
function splitLeadingCd(line: string): { kept: string; run: string } | null {
  const kept = LEADING_CD.exec(line)?.[0] ?? "";
  const run = line.slice(kept.length);
  const commands = readShellLine(run);
  if (!commands || commands.some(changesDirectory)) return null;
  return kept === "" || joinsOnlyByAndOrPipe(run) ? { kept, run } : null;
}

/**
 * The line that runs `line` through a grant, or null to leave it as typed: it is
 * not heavy, holds a server or a watch, already asks for a grant, moves the shell's directory, or is not one
 * a new shell would run with the same meaning. `cli` is the absolute words that
 * start `hundredfold` on the host.
 */
export function wrap(line: string, rules: readonly HeavyRule[], cli: readonly string[]): { line: string } | null {
  const commands = readShellLine(line);
  if (cli.length === 0 || !commands || commands.some((words) => grantAt(words) >= 0)) return null;
  const split = hasRecursiveGlob(line) ? null : splitLeadingCd(line);
  if (!split || heavyRulesIn(split.run, rules).length === 0) return null;
  if (commands.some((words) => neverEnds(words, rules, heavyRuleFor(words, rules)))) return null;
  return { line: `${split.kept}${cli.map(shellQuoteWord).join(" ")} grant run --auto --shell ${shellQuoteWord(split.run)}` };
}
