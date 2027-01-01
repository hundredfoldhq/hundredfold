/** What a `find` command line selects and does with it, for the command policy. */
import { unquote } from "../work-grants/grant-line.js";

const EXEC_ACTION = /^-(?:exec|execdir|ok|okdir)$/;
const NAME_TEST = /^-(i?)(name|path|wholename)$/;
const START_OF_EXPRESSION = /^(?:-.|[(!]$)/;
/** Words that are always true and change nothing about which files are reached. */
const ALWAYS_TRUE = /^-(?:true|print|print0|ls|depth|d|xdev|mount|follow|noleaf|daystart)$/;

/** What a `-delete` amounts to, as a command line on what is found. */
export const DELETES: string[] = ["rm", "-r", "{}"];

/** A `-name` or `-path` test of a `find`. */
export interface NameTest {
  is: "name";
  pattern: string;
  wholePath: boolean;
  ignoreCase: boolean;
}

/** One primary of a `find` expression. An `unknown` one may hold or not: it is not read here. */
type FindPrimary =
  | NameTest
  | { is: "type"; types: readonly string[] }
  | { is: "run"; words: string[]; batched: boolean }
  | { is: "delete" | "prune" | "true" | "false" | "unknown" }
  | { is: "group"; list: FindList };

interface FindTerm {
  negated: boolean;
  primary: FindPrimary;
}

/** A `find` expression: the parts a `,` separates, in each those `-o` does, and in each of those the terms that all have to hold. */
type FindList = FindTerm[][][];

export interface FindCommand {
  starts: string[];
  expression: FindList;
  minDepth: number;
  maxDepth: number;
  /** Whether a directory's contents come before it (`-depth`, `-delete`), so that a `-prune` leaves nothing out. */
  depthFirst: boolean;
  deletes: boolean;
  /** Every test of a name or a path, wherever it stands in the expression. */
  nameTests: NameTest[];
  /** The command lines it runs on what it finds, the words as written. */
  runs: string[][];
}

/** A `find` being read: the list being filled, those around it and whether the next term is negated. */
interface Reader {
  find: FindCommand;
  args: readonly string[];
  plain: readonly string[];
  list: FindList;
  around: FindList[];
  negated: boolean;
}

const emptyList = (): FindList => [[[]]];

/** Reads the arguments of a `find`, as written. */
export function readFind(args: readonly string[]): FindCommand {
  const plain = args.map(unquote);
  const expression = emptyList();
  const find: FindCommand = { starts: [], expression, minDepth: 0, maxDepth: Infinity, depthFirst: false, deletes: false, nameTests: [], runs: [] };
  const reader: Reader = { find, args, plain, list: expression, around: [], negated: false };
  for (let i = readStarts(find, plain); i < plain.length;) i = readWord(reader, i);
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

/** The words that join, group and negate the primaries. `-a` is what stands between two terms anyway. */
const OPERATORS = new Map<string, (reader: Reader) => void>([
  ["!", negate],
  ["-not", negate],
  ["(", openGroup],
  [")", closeGroup],
  [",", (reader) => void reader.list.push([[]])],
  ["-o", nextAlternative],
  ["-or", nextAlternative],
  ["-a", () => {}],
  ["-and", () => {}],
]);

function negate(reader: Reader): void {
  reader.negated = !reader.negated;
}

function closeGroup(reader: Reader): void {
  reader.list = reader.around.pop() ?? reader.list;
}

function nextAlternative(reader: Reader): void {
  reader.list.at(-1)!.push([]);
}

/** Reads the operator or primary at `at` and says where the next one is. */
function readWord(reader: Reader, at: number): number {
  const operator = OPERATORS.get(reader.plain[at]!);
  if (!operator) return readPrimary(reader, at);
  operator(reader);
  return at + 1;
}

function addTerm(reader: Reader, primary: FindPrimary): void {
  reader.list.at(-1)!.at(-1)!.push({ negated: reader.negated, primary });
  reader.negated = false;
}

function openGroup(reader: Reader): void {
  const list = emptyList();
  addTerm(reader, { is: "group", list });
  reader.around.push(reader.list);
  reader.list = list;
}

/** Reads the test or action at `at`, with its arguments, and says where the next word is. */
function readPrimary(reader: Reader, at: number): number {
  const { find, plain } = reader;
  const word = plain[at]!;
  const value = plain[at + 1] ?? "";
  if (EXEC_ACTION.test(word)) return readRun(reader, at + 1);
  const name = NAME_TEST.exec(word);
  if (name) {
    const test: NameTest = { is: "name", pattern: value, wholePath: name[2] !== "name", ignoreCase: name[1] === "i" };
    find.nameTests.push(test);
    addTerm(reader, test);
  } else if (word === "-type") addTerm(reader, { is: "type", types: value.split(",") });
  else if (word === "-maxdepth") find.maxDepth = Number(value);
  else if (word === "-mindepth") find.minDepth = Number(value);
  else {
    addTerm(reader, { is: plainPrimary(word) });
    find.deletes ||= word === "-delete";
    find.depthFirst ||= /^-(?:delete|depth|d)$/.test(word);
    return at + 1;
  }
  return at + 2;
}

/** What a primary that takes no argument read here is. */
function plainPrimary(word: string): "delete" | "prune" | "true" | "false" | "unknown" {
  if (word === "-delete") return "delete";
  if (word === "-prune") return "prune";
  if (word === "-false") return "false";
  return ALWAYS_TRUE.test(word) ? "true" : "unknown";
}

/** Reads the command of an `-exec` from `from`, up to `;` or `{} +`, and says where the expression goes on. */
function readRun(reader: Reader, from: number): number {
  const { args, plain } = reader;
  let end = from;
  while (end < plain.length && plain[end] !== ";" && !(plain[end] === "+" && plain[end - 1] === "{}")) end++;
  const words = args.slice(from, end);
  reader.find.runs.push(words);
  addTerm(reader, { is: "run", words, batched: plain[end] === "+" });
  return end + 1;
}

/** Whether `find` picks files by their names: a name test that has to hold, other than to leave something out. */
export function selectsByName(list: FindList): boolean {
  return list.some((alternatives) =>
    alternatives.some(
      (terms) =>
        !terms.some(({ primary }) => primary.is === "prune") &&
        terms.some(({ negated, primary }) => !negated && (primary.is === "name" || (primary.is === "group" && selectsByName(primary.list)))),
    ),
  );
}

/** What an expression can come to for one file, as bits: its truth, and whether a `-prune` or an opening action was reached. */
const HOLDS = 1;
const PRUNES = 2;
const OPENS = 4;
type Outcomes = ReadonlySet<number>;

/** The file an expression is tried on, and how to tell what holds for it and what opens it. */
interface Trial {
  path: string;
  directory: boolean;
  /** Whether the pattern holds of the name, or undefined where that cannot be told. */
  matches: (pattern: string, name: string) => boolean | undefined;
  opens: (run: readonly string[], path: string) => boolean;
}

/** The outcomes of `first` followed by `next`, which is reached only from those `goesOn` holds for. */
function followed(first: Outcomes, goesOn: (outcome: number) => boolean, next: () => Outcomes): Outcomes {
  const all = new Set<number>();
  let rest: Outcomes | undefined;
  for (const outcome of first) {
    if (!goesOn(outcome)) {
      all.add(outcome);
      continue;
    }
    rest ??= next();
    for (const after of rest) all.add((outcome & (PRUNES | OPENS)) | after);
  }
  return all;
}

const holds = (outcome: number): boolean => (outcome & HOLDS) !== 0;

function listOutcomes(list: FindList, trial: Trial): Outcomes {
  const all = (terms: FindTerm[]): Outcomes => terms.reduce<Outcomes>((before, term) => followed(before, holds, () => termOutcomes(term, trial)), new Set([HOLDS]));
  const any = (alternatives: FindTerm[][]): Outcomes => alternatives.reduce<Outcomes>((before, terms) => followed(before, (o) => !holds(o), () => all(terms)), new Set([0]));
  return list.reduce<Outcomes>((before, alternatives) => followed(before, () => true, () => any(alternatives)), new Set([0]));
}

function termOutcomes({ negated, primary }: FindTerm, trial: Trial): Outcomes {
  const outcomes = primaryOutcomes(primary, trial);
  return negated ? new Set([...outcomes].map((outcome) => outcome ^ HOLDS)) : outcomes;
}

function primaryOutcomes(primary: FindPrimary, trial: Trial): Outcomes {
  if (primary.is === "group") return listOutcomes(primary.list, trial);
  if (primary.is !== "run") return new Set(plainOutcomes(primary, trial));
  const opened = trial.opens(primary.words, trial.path) ? OPENS : 0;
  return new Set(primary.batched ? [opened | HOLDS] : [opened | HOLDS, opened]);
}

/** What a primary that runs no command and holds no others can come to. */
function plainOutcomes(primary: Exclude<FindPrimary, { is: "run" | "group" }>, trial: Trial): number[] {
  switch (primary.is) {
    case "name":
      return nameOutcomes(primary, trial);
    case "type":
      return [primary.types.includes(trial.directory ? "d" : "f") ? HOLDS : 0];
    case "delete":
      // Told of the action reached; it opens what it deletes whatever the answer.
      trial.opens(DELETES, trial.path);
      return [OPENS | HOLDS, OPENS];
    case "prune":
      return [PRUNES | HOLDS];
    case "unknown":
      return [HOLDS, 0];
    default:
      return [primary.is === "true" ? HOLDS : 0];
  }
}

function nameOutcomes(test: NameTest, { path, matches }: Pick<Trial, "path" | "matches">): number[] {
  const name = test.wholePath ? path : path.replace(/^.*\//, "");
  // `*` matches a `/` in these patterns, so it is made an ordinary character.
  const [pattern, text] = [test.pattern, name].map((part) => part.replaceAll("/", "\u0001"));
  const holds = test.ignoreCase ? matches(pattern!.toLowerCase(), text!.toLowerCase()) : matches(pattern!, text!);
  return holds === undefined ? [HOLDS, 0] : [holds ? HOLDS : 0];
}

/** Whether any name or path test of `find` may hold of what it would print as `path`. */
export function mayBeNamed(find: FindCommand, path: string, matches: Trial["matches"]): boolean {
  return find.nameTests.some((test) => nameOutcomes(test, { path, matches }).includes(HOLDS));
}

/**
 * Whether `find` can open the regular file it would print as `printed`, `depth`
 * levels below where it starts: no directory on the way is surely pruned, and an
 * action that `opens` accepts can be reached for the file itself. With `directory`,
 * what is tried there is a directory.
 */
export function findOpens(find: FindCommand, printed: string, depth: number, trialOf: Pick<Trial, "matches" | "opens"> & { directory?: boolean }): boolean {
  if (depth > find.maxDepth || depth < find.minDepth) return false;
  const parts = printed.split("/");
  const outcomes = (path: string, directory: boolean) => [...listOutcomes(find.expression, { ...trialOf, path, directory })];
  // `level` counts down from the start, which is level 0; `find` tries nothing above `-mindepth` there.
  for (let level = Math.max(find.minDepth, 0, depth - parts.length + 1); !find.depthFirst && level < depth; level++) {
    if (outcomes(parts.slice(0, parts.length - depth + level).join("/"), true).every((outcome) => outcome & PRUNES)) return false;
  }
  return outcomes(printed, trialOf.directory ?? false).some((outcome) => outcome & OPENS);
}

/** A file as `find` would print it, `depth` levels below where it starts. */
export interface PrintedFile {
  printed: string;
  depth: number;
  directory: boolean;
}

/**
 * The command lines `find` can reach for a file (see {@link findOpens}), a `-delete` among them as {@link DELETES}.
 * With `itself`, not those reached only for a directory on the way.
 */
export function runsReached(find: FindCommand, { printed, depth, directory }: PrintedFile, matches: Trial["matches"], itself = false): string[][] {
  const reached = new Set<string[]>();
  const opens = (run: readonly string[], path: string): boolean => {
    if (!itself || path === printed) reached.add(run as string[]);
    return false;
  };
  findOpens(find, printed, depth, { matches, directory, opens });
  return [...reached];
}
