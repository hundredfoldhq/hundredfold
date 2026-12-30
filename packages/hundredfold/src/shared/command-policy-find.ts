/** What a `find` command line selects and does with it, for the command policy. */
import { unquote } from "../work-grants/grant-line.js";

const EXEC_ACTION = /^-(?:exec|execdir|ok|okdir)$/;
const NAME_TEST = /^-(i?)(name|path|wholename)$/;
const START_OF_EXPRESSION = /^(?:-.|[(!]$)/;

interface FindTest {
  pattern: string;
  /** Whether it looks at the whole path rather than the last part. */
  wholePath: boolean;
  ignoreCase: boolean;
  negated: boolean;
}

export interface FindCommand {
  starts: string[];
  tests: FindTest[];
  /** The tests in front of a `-prune`: what they hold for is not searched. */
  pruned: FindTest[];
  /** `-o`, `,` or a parenthesis: not every test has to hold. */
  grouped: boolean;
  /** Whether a `-type` leaves regular files out. */
  skipsFiles: boolean;
  maxDepth: number;
  deletes: boolean;
  /** The command lines it runs on what it finds, the words as written. */
  runs: string[][];
}

/** Reads the arguments of a `find`, as written. */
export function readFind(args: readonly string[]): FindCommand {
  const plain = args.map(unquote);
  const find: FindCommand = { starts: [], tests: [], pruned: [], grouped: false, skipsFiles: false, maxDepth: Infinity, deletes: false, runs: [] };
  let i = readStarts(find, plain);
  let negated = false;
  while (i < plain.length) {
    const word = plain[i]!;
    if (word === "!" || word === "-not") {
      negated = !negated;
      i++;
      continue;
    }
    i = EXEC_ACTION.test(word) ? readRun(find, args, plain, i + 1) : readTest(find, plain, i, negated);
    negated = false;
  }
  return find;
}

/** Reads the options and starting points of a `find`, and says where its expression starts. */
function readStarts(find: FindCommand, plain: readonly string[]): number {
  let i = 0;
  for (; /^-(?:[HLP]|O\d*|D)$/.test(plain[i] ?? ""); i++) if (plain[i] === "-D") i++;
  for (; i < plain.length && !START_OF_EXPRESSION.test(plain[i]!); i++) find.starts.push(plain[i]!);
  if (find.starts.length === 0) find.starts.push(".");
  return i;
}

/** Reads the command of an `-exec` from `from`, up to `;` or `{} +`, and says where the expression goes on. */
function readRun(find: FindCommand, args: readonly string[], plain: readonly string[], from: number): number {
  let end = from;
  while (end < plain.length && plain[end] !== ";" && !(plain[end] === "+" && plain[end - 1] === "{}")) end++;
  find.runs.push(args.slice(from, end));
  return end + 1;
}

/** Reads the test or action at `at` and says where the next one is. */
function readTest(find: FindCommand, plain: readonly string[], at: number, negated: boolean): number {
  const word = plain[at]!;
  const value = plain[at + 1] ?? "";
  const name = NAME_TEST.exec(word);
  if (name) find.tests.push({ pattern: value, wholePath: name[2] !== "name", ignoreCase: name[1] === "i", negated });
  else if (word === "-maxdepth") find.maxDepth = Number(value);
  else if (word === "-type") find.skipsFiles ||= value.split(",").includes("f") === negated;
  else {
    if (/^(?:-o|-or|,|\()$/.test(word)) find.grouped = true;
    else if (word === "-delete") find.deletes = true;
    else if (word === "-prune") find.pruned.push(...find.tests.splice(0));
    return at + 1;
  }
  return at + 2;
}

/**
 * Whether the tests of `find` can select the regular file it would print as
 * `printed`, `depth` levels below where it starts. `matches` compares a pattern
 * with a name in which no `/` is left.
 */
export function findSelects(find: FindCommand, printed: string, depth: number, matches: (pattern: string, name: string) => boolean): boolean {
  if (depth > find.maxDepth) return false;
  const holdsFor = (test: FindTest, file: string): boolean => {
    const name = test.wholePath ? file : file.replace(/^.*\//, "");
    // `*` matches a `/` in these patterns, so it is made an ordinary character.
    const [pattern, text] = [test.pattern, name].map((part) => part.replaceAll("/", "\u0001"));
    return test.ignoreCase ? matches(pattern!.toLowerCase(), text!.toLowerCase()) : matches(pattern!, text!);
  };
  const holds = (test: FindTest): boolean => holdsFor(test, printed);
  const parts = printed.split("/");
  const directories = Array.from({ length: Math.min(depth, parts.length) }, (_, i) => parts.slice(0, parts.length - i).join("/"));
  if (find.pruned.some((test) => directories.some((directory) => holdsFor(test, directory) !== test.negated))) return false;
  const wanted = find.tests.filter((test) => !test.negated);
  if (find.grouped) return wanted.length === 0 || wanted.some(holds);
  return !find.skipsFiles && find.tests.every((test) => holds(test) !== test.negated);
}
