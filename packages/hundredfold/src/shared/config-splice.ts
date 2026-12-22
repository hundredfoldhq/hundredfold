// Turns the text of config.yaml into the text that says `wanted`, by editing only what differs. Dumping the whole object
// loses every comment, the key order and the operator's formatting, so this splices the changed spans into the text as it
// stands. The result is then read back the way the gateway reads it: unless it parses to exactly `wanted`, nothing is
// returned and nothing should be written.

import { isDeepStrictEqual } from "node:util";
import jsYaml from "js-yaml";
import YAML, { isAlias, isMap, isNode, isScalar, isSeq } from "yaml";
import type { Alias, Node, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";

/** Distinguishable from a programming error so callers can report it to the operator
 *  rather than crash. `code` carries the fs errno when the read is what failed, which
 *  is how a caller tells "no config yet" (ENOENT) from "cannot read it" (EACCES). */
export class ConfigDocumentError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ConfigDocumentError";
    this.code = code;
  }
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Where a value sits, which decides how a new one may be written there. */
interface Place {
  /** Just past the `:` or `-` that introduces the value. */
  after: number;
  /** The column of the key or dash. */
  column: number;
  /** Whether it follows a dash, where a block collection may start on the same line. */
  item: boolean;
  inFlow: boolean;
  /** Whether a comment follows the value on its line, which a block scalar would swallow. */
  commented?: boolean;
}

interface Context {
  text: string;
  indent: number;
  indentSequences: boolean;
  /** How strings that are written anew are to be quoted. */
  quoting: jsYaml.DumpOptions;
  /** What each anchor's node will hold once saved; `GONE` when the node does not survive. */
  anchors: Map<string, unknown>;
}

const GONE = Symbol("gone");
const MERGE_KEY = "<<";

type Mapping = Record<string, unknown>;
type AnyPair = Pair<unknown, unknown>;

const isMapping = (value: unknown): value is Mapping =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof Uint8Array);

const isCollection = (value: unknown): value is Mapping | unknown[] => Array.isArray(value) || isMapping(value);

const isEmptyCollection = (value: unknown): boolean => isCollection(value) && Object.keys(value).length === 0;

/** `wanted` as a YAML file can hold it: an absent key and an `undefined` one are the same thing on disk. */
export function asWritten(value: unknown): unknown {
  return value === undefined ? undefined : jsYaml.load(jsYaml.dump(value, { noRefs: true, lineWidth: -1 }));
}

function readYaml(text: string, label: string): unknown {
  try {
    return jsYaml.load(text);
  } catch (error) {
    throw new ConfigDocumentError(`${label} is not valid YAML, so it was not overwritten: ${(error as Error).message}`);
  }
}

/* ── Positions ────────────────────────────────────────────────────────────── */

const lineStart = (text: string, at: number): number => text.lastIndexOf("\n", at - 1) + 1;

/** Just past the newline that ends the line `at` is on. */
function nextLine(text: string, at: number): number {
  const newline = text.indexOf("\n", at);
  return newline < 0 ? text.length : newline + 1;
}

const columnOf = (text: string, at: number): number => at - lineStart(text, at);

/** Whether nothing but spaces comes before `at` on its line. */
const startsLine = (text: string, at: number): boolean => text.slice(lineStart(text, at), at).trim() === "";

function trimmedEnd(text: string, start: number, end: number): number {
  let at = end;
  while (at > start && /\s/.test(text[at - 1]!)) at--;
  return at;
}

const rangeOf = (node: unknown): [number, number] => {
  const range = (node as Node).range!;
  return [range[0], range[1]];
};

const pairStart = (pair: AnyPair): number => rangeOf(pair.key)[0];

/** Where a pair's value is introduced: just past the colon after its key. */
function afterColon(text: string, pair: AnyPair): number {
  const colon = text.indexOf(":", rangeOf(pair.key)[1]);
  return colon < 0 ? rangeOf(pair.key)[1] : colon + 1;
}

/** Where a node's own text stops, leaving out the comments and blank lines that follow it. */
function contentEnd(context: Context, node: unknown, floor: number): number {
  if (!isNode(node)) return floor;
  if (isMap(node) && !node.flow) {
    const last = node.items.at(-1) as AnyPair | undefined;
    if (last) return contentEnd(context, last.value, afterColon(context.text, last));
  }
  if (isSeq(node) && !node.flow) {
    const last = node.items.at(-1);
    if (last !== undefined) return contentEnd(context, last, floor);
  }
  const [start, end] = rangeOf(node);
  return Math.max(floor, trimmedEnd(context.text, start, end));
}

const pairEnd = (context: Context, pair: AnyPair): number =>
  contentEnd(context, pair.value, isNode(pair.value) ? afterColon(context.text, pair) : rangeOf(pair.key)[1]);

/* ── Rendering ────────────────────────────────────────────────────────────── */

const flowText = (value: unknown): string => jsYaml.dump(value, { flowLevel: 0, noRefs: true, lineWidth: -1 }).trimEnd();

const indented = (block: string, column: number): string =>
  block.split("\n").map((line) => (line ? " ".repeat(column) + line : line)).join("\n");

/** A non-empty collection in block style, every line starting at `column`. */
function blockText(context: Context, value: unknown, column: number): string {
  const block = jsYaml.dump(value, { ...context.quoting, indent: context.indent, noArrayIndent: !context.indentSequences, noRefs: true, lineWidth: -1 });
  return indented(block.trimEnd(), column);
}

/** A scalar (or an empty collection) as it follows a key or a dash, quoted the way the value it replaces was. */
function scalarText(context: Context, value: unknown, previous: unknown, place: Pick<Place, "column" | "inFlow" | "commented">): string {
  if (typeof value !== "string") return flowText(value);
  const style = isScalar(previous) ? (previous as Scalar).type : undefined;
  if (style === "QUOTE_DOUBLE") return JSON.stringify(value);
  // eslint-disable-next-line no-control-regex
  if (style === "QUOTE_SINGLE" && !/[\u0000-\u001f]/.test(value)) return `'${value.replaceAll("'", "''")}'`;
  if (place.inFlow) return flowText([value]).slice(1, -1);
  if (place.commented && value.includes("\n")) return JSON.stringify(value);
  // A multi-line string becomes a block scalar, whose lines are indented under the key.
  const [first, ...rest] = jsYaml.dump(value, { ...context.quoting, indent: context.indent, lineWidth: -1 }).trimEnd().split("\n");
  return rest.length ? `${first}\n${indented(rest.join("\n"), place.column)}` : first!;
}

/* ── Values ───────────────────────────────────────────────────────────────── */

/** The anchors inside a node that is being dropped: an alias to one of them has to be written out in full. */
function forget(context: Context, node: unknown): void {
  if (!isNode(node)) return;
  YAML.visit(node as Node & YAML.Node, {
    Node: (_key, child) => {
      const anchor = (child as { anchor?: string }).anchor;
      if (anchor) context.anchors.set(anchor, GONE);
    },
  });
}

const forgetPair = (context: Context, pair: AnyPair): void => {
  forget(context, pair.key);
  forget(context, pair.value);
};

/** What is being replaced: its span, empty when the value is only introduced, and the anchor to keep on it. */
interface Span {
  node: unknown;
  present: boolean;
  start: number;
  end: number;
  anchor?: string;
}

/** The comment on the first line of `text`, without the space before it. */
const commentIn = (text: string): string | undefined => /(^|\s)#.*/.exec(text.split("\n")[0]!)?.[0].trim();

const spaced = (comment: string | undefined): string => (comment ? ` ${comment}` : "");

/** An anchor precedes the value on the introducing line, and has to stay there. */
const leadOf = ({ anchor }: Span): string => (anchor ? ` &${anchor}` : "");

/** The old value is dropped, and its anchor now stands for the new one. */
function spanOf(context: Context, node: unknown, value: unknown, place: Place): Span {
  if (!isNode(node)) return { node, present: false, start: place.after, end: place.after };
  forget(context, node);
  const anchor = (node as { anchor?: string }).anchor;
  if (anchor) context.anchors.set(anchor, value);
  return { node, present: true, start: rangeOf(node)[0], end: contentEnd(context, node, place.after), anchor };
}

function replaceInFlow(value: unknown, span: Span, place: Place): Edit[] {
  if (span.present && span.end > span.start) return [{ start: span.start, end: span.end, text: flowText(value) }];
  return [{ start: place.after, end: place.after, text: ` ${flowText(value)}` }];
}

/** A scalar, or an empty collection, goes on the introducing line. */
function replaceWithScalar(context: Context, value: unknown, span: Span, place: Place): Edit[] {
  const { text } = context;
  const introducing = text.slice(place.after, nextLine(text, place.after));
  // Nothing was written here (`key:   # hint`): the value goes in after the colon or dash, ahead of any comment.
  if (span.end <= span.start) {
    const rendered = scalarText(context, value, span.node, { ...place, commented: commentIn(introducing) !== undefined });
    return [{ start: place.after, end: place.after, text: `${leadOf(span)} ${rendered}` }];
  }
  const commented = /^[ \t]*#/.test(text.slice(span.end, nextLine(text, span.end))) || commentIn(introducing) !== undefined;
  const rendered = scalarText(context, value, span.node, { ...place, commented });
  const sameLine = !text.slice(place.after, span.start).includes("\n");
  if (sameLine) return [{ start: span.start, end: span.end, text: rendered }];
  // The old value is on the lines below: the new one moves up beside its key.
  return [{ start: place.after, end: span.end, text: `${leadOf(span)} ${rendered}${spaced(commentIn(introducing))}` }];
}

/** A collection with something in it goes on the lines below. */
function replaceWithBlock(context: Context, value: unknown, span: Span, place: Place): Edit[] {
  const { text } = context;
  const { start, end } = span;
  const step = Array.isArray(value) && !context.indentSequences ? 0 : context.indent;
  // Nothing was written here: the block goes under the introducing line, which keeps its comment as it is.
  if (end <= start) {
    const at = nextLine(text, place.after) - 1;
    return [{ start: at, end: at, text: `\n${blockText(context, value, place.column + (place.item ? context.indent : step))}` }];
  }
  if (place.item && !startsLine(text, start)) {
    return [{ start, end, text: blockText(context, value, columnOf(text, start)).trimStart() }];
  }
  const between = text.slice(place.after, start);
  const rest = text.slice(end, nextLine(text, end)).replace(/\n$/, "");
  // A comment that shared the line with the old value moves up beside the key.
  const comment = commentIn(between.includes("\n") ? between : between + rest);
  const stop = /^\s*(#.*)?$/.test(rest) ? end + rest.length : end;
  return [{ start: place.after, end: stop, text: `${leadOf(span)}${spaced(comment)}\n${blockText(context, value, place.column + step)}` }];
}

/** Write `value` over whatever stands at `place`, keeping an anchor and a comment on the introducing line. */
function replaceValue(context: Context, node: unknown, value: unknown, place: Place): Edit[] {
  const span = spanOf(context, node, value, place);
  if (place.inFlow) return replaceInFlow(value, span, place);
  const onTheLine = !isCollection(value) || isEmptyCollection(value);
  return onTheLine ? replaceWithScalar(context, value, span, place) : replaceWithBlock(context, value, span, place);
}

function editAlias(context: Context, alias: Alias, value: unknown, place: Place): Edit[] {
  const anchored = context.anchors.get(alias.source);
  if (anchored !== GONE && isDeepStrictEqual(anchored, value)) return [];
  const [start, end] = rangeOf(alias);
  if (!isCollection(value) || isEmptyCollection(value)) {
    const commented = /^[ \t]*#/.test(context.text.slice(end, nextLine(context.text, end)));
    return [{ start, end, text: scalarText(context, value, undefined, { ...place, commented }) }];
  }
  if (place.inFlow) return [{ start, end, text: flowText(value) }];
  return replaceValue(context, alias, value, place);
}

/** The edits that make the node at `place`, which holds `before`, hold `after`. */
function editValue(context: Context, node: unknown, before: unknown, after: unknown, place: Place): Edit[] {
  if (!isNode(node)) return isDeepStrictEqual(before, after) ? [] : replaceValue(context, node, after, place);
  if (isAlias(node)) return editAlias(context, node, after, place);
  const anchor = (node as { anchor?: string }).anchor;
  if (anchor) context.anchors.set(anchor, after);
  return editCollection(context, node, before, after, place) ?? (isDeepStrictEqual(before, after) ? [] : replaceValue(context, node, after, place));
}

/** The edits inside a mapping or list that stays one, or null when the value is anything else. */
function editCollection(context: Context, node: Node, before: unknown, after: unknown, place: Place): Edit[] | null {
  if (isMap(node) && isMapping(after) && isMapping(before)) return editMap(context, node as YAMLMap, before, after, place);
  if (isSeq(node) && Array.isArray(after) && Array.isArray(before)) return editSeq(context, node as YAMLSeq, before, after, place);
  return null;
}

/* ── Mappings ─────────────────────────────────────────────────────────────── */

const keyOf = (pair: AnyPair): string | null => (isScalar(pair.key) ? String((pair.key as Scalar).value) : null);

/** What the `<<` keys of a mapping will bring in once saved, or null when that cannot be told. */
function inherited(context: Context, merges: AnyPair[]): Mapping | null {
  const sources = merges.flatMap((pair) => (isSeq(pair.value) ? (pair.value as YAMLSeq).items : [pair.value]));
  let result: Mapping = {};
  for (const source of sources.reverse()) {
    if (!isAlias(source)) return null;
    const value = context.anchors.get((source as Alias).source);
    if (!isMapping(value)) return null;
    result = { ...result, ...value };
  }
  return result;
}

interface MapChange {
  kept: AnyPair[];
  removed: Set<AnyPair>;
  added: [string, unknown][];
}

/** Which pairs stay, which go and what is new; null when the mapping cannot be edited key by key. */
function mapChange(context: Context, node: YAMLMap, after: Mapping): MapChange | null {
  const pairs = node.items as AnyPair[];
  if (pairs.some((pair) => keyOf(pair) === null)) return null;
  const merges = pairs.filter((pair) => keyOf(pair) === MERGE_KEY);
  const explicit = pairs.filter((pair) => !merges.includes(pair));
  const fromMerge = merges.length ? inherited(context, merges) : {};
  if (!fromMerge) return null;
  // A key that a merge brings in cannot be taken away by leaving it out.
  if (Object.keys(fromMerge).some((key) => !(key in after))) return null;

  const removed = new Set(explicit.filter((pair) => !Object.hasOwn(after, keyOf(pair)!)));
  const present = new Set(explicit.map((pair) => keyOf(pair)!));
  const added = Object.entries(after).filter(([key, value]) => !present.has(key) && !(Object.hasOwn(fromMerge, key) && isDeepStrictEqual(fromMerge[key], value)));
  return { kept: explicit, removed, added };
}

/** Runs of consecutive entries that `removed` holds, as [first, last] positions. */
function runs<T>(items: T[], removed: Set<T>): [number, number][] {
  const found: [number, number][] = [];
  items.forEach((item, at) => {
    if (!removed.has(item)) return;
    const last = found.at(-1);
    if (last && last[1] === at - 1) last[1] = at;
    else found.push([at, at]);
  });
  return found;
}

/** What happens to a `{…}` or `[…]` collection: where each entry stands, which go, and what is added. */
interface FlowChange {
  spans: [number, number][];
  removed: boolean[];
  added: string[];
}

/** Whether nothing but its comma and comment shares a line with this entry. */
const hasOwnLine = (text: string, [start, end]: [number, number]): boolean =>
  startsLine(text, start) && /^[ \t]*,?[ \t]*(#.*)?\n/.test(text.slice(end, nextLine(text, end)));

/** A removed entry takes its line, comma and comment with it; an added one gets a line of its own. */
function editFlowLines(text: string, { spans, removed, added }: FlowChange): Edit[] {
  const edits = spans.flatMap(([start, end], at) => (removed[at] ? [{ start: lineStart(text, start), end: nextLine(text, end), text: "" }] : []));
  if (added.length === 0) return edits;
  const [start, end] = spans.at(-1)!;
  if (!removed.at(-1) && !/^\s*,/.test(text.slice(end))) edits.push({ start: end, end, text: "," });
  const at = nextLine(text, end);
  const indent = startsLine(text, start) ? columnOf(text, start) : /^ */.exec(text.slice(lineStart(text, start)))![0].length + 2;
  edits.push({ start: at, end: at, text: added.map((entry) => `${" ".repeat(indent)}${entry},\n`).join("") });
  return edits;
}

/** Whether the collection can be edited line by line, which leaves every comment with its entry. */
function editsByLine(text: string, { spans, removed }: FlowChange, node: unknown): boolean {
  const last = spans.at(-1);
  if (!last || lineStart(text, rangeOf(node)[1] - 1) <= last[1]) return false;
  return spans.every((span, at) => !removed[at] || hasOwnLine(text, span));
}

/** Cut entries out of a `{…}` or `[…]` collection and add others at its end, commas included. */
function editFlow(text: string, node: unknown, change: FlowChange): Edit[] {
  if (editsByLine(text, change, node)) return editFlowLines(text, change);
  const { spans, added } = change;
  const gone = new Set(change.removed.flatMap((removed, at) => (removed ? [at] : [])));
  const edits: Edit[] = [];
  for (const [first, last] of runs([...spans.keys()], gone)) {
    const end = spans[last]![1];
    if (last < spans.length - 1) edits.push({ start: spans[first]![0], end: spans[last + 1]![0], text: "" });
    else if (first > 0) edits.push({ start: spans[first - 1]![1], end, text: "" });
    else edits.push({ start: spans[first]![0], end, text: "" });
  }
  if (added.length) {
    const at = spans.length ? spans.at(-1)![1] : rangeOf(node)[0] + 1;
    const comma = spans.length > gone.size ? ", " : "";
    edits.push({ start: at, end: at, text: `${comma}${added.join(", ")}` });
  }
  return edits;
}

/** Take the lines of removed pairs out of a block mapping, leaving the comments above them. */
function removePairs(context: Context, pairs: AnyPair[], removed: Set<AnyPair>): Edit[] {
  const { text } = context;
  return runs(pairs, removed).map(([first, last]) => {
    const start = pairStart(pairs[first]!);
    const end = nextLine(text, pairEnd(context, pairs[last]!));
    if (startsLine(text, start)) return { start: lineStart(text, start), end, text: "" };
    // The first key of a list entry shares its line with the dash: the next key moves up to it.
    const next = pairs[last + 1];
    return next ? { start, end: pairStart(next), text: "" } : { start, end, text: "" };
  });
}

function editFlowMap(context: Context, node: YAMLMap, change: MapChange, after: Mapping, place: Place): Edit[] {
  if (node.items.length === 0 && change.added.length && !place.inFlow) return replaceValue(context, node, after, place);
  const span = (pair: AnyPair): [number, number] => [pairStart(pair), pairEnd(context, pair)];
  const added = change.added.map(([key, value]) => flowText({ [key]: value }).slice(1, -1));
  const pairs = node.items as AnyPair[];
  return editFlow(context.text, node, { spans: pairs.map(span), removed: pairs.map((pair) => change.removed.has(pair)), added });
}

function editBlockMap(context: Context, node: YAMLMap, change: MapChange, after: Mapping, place: Place): Edit[] {
  const pairs = node.items as AnyPair[];
  const allGone = change.removed.size === pairs.length;
  // `{}` goes beside the key, so the comments that stood among the removed lines stay where they are.
  const braces = allGone && change.added.length === 0 && !place.item && !node.anchor && place.after > 0 && startsLine(context.text, pairStart(pairs[0]!));
  if (allGone && !braces) return replaceValue(context, node, after, place);
  const edits = removePairs(context, pairs, change.removed);
  if (braces) edits.push({ start: place.after, end: place.after, text: " {}" });
  if (change.added.length) {
    const column = columnOf(context.text, pairStart(pairs[0]!));
    const at = nextLine(context.text, pairEnd(context, pairs.at(-1)!));
    const lines = change.added.map(([key, value]) => blockText(context, { [key]: value }, column));
    edits.push({ start: at, end: at, text: `${lines.join("\n")}\n` });
  }
  return edits;
}

/** What cannot be edited key by key is written out whole. */
function replaceMap(context: Context, node: YAMLMap, before: Mapping, after: Mapping, place: Place): Edit[] {
  // A `<<` is written out even when the mapping holds what it did: its source may have changed or gone.
  const untouched = isDeepStrictEqual(before, after) && !node.items.some((pair) => keyOf(pair as AnyPair) === MERGE_KEY);
  return untouched ? [] : replaceValue(context, node, after, place);
}

/** The edits inside the values of the keys that stay. */
function editKept(context: Context, node: YAMLMap, change: MapChange, values: { before: Mapping; after: Mapping }, place: Place): Edit[] {
  const inFlow = place.inFlow || node.flow === true;
  return change.kept.flatMap((pair) => {
    if (change.removed.has(pair)) {
      forgetPair(context, pair);
      return [];
    }
    const key = keyOf(pair)!;
    const inner: Place = { after: afterColon(context.text, pair), column: columnOf(context.text, pairStart(pair)), item: false, inFlow };
    return editValue(context, pair.value, values.before[key], values.after[key], inner);
  });
}

function editMap(context: Context, node: YAMLMap, before: Mapping, after: Mapping, place: Place): Edit[] {
  const change = mapChange(context, node, after);
  if (!change) return replaceMap(context, node, before, after, place);

  const edits = editKept(context, node, change, { before, after }, place);
  if (change.removed.size === 0 && change.added.length === 0) return edits;
  const shape = node.flow ? editFlowMap(context, node, change, after, place) : editBlockMap(context, node, change, after, place);
  return [...edits, ...shape];
}

/* ── Lists ────────────────────────────────────────────────────────────────── */

const idOf = (value: unknown): unknown => (isMapping(value) ? value.id : undefined);

/** Whether most of an entry but its id is unchanged, which makes a new id a rename rather than another entry. */
function renamed(from: unknown, to: unknown): boolean {
  if (!isMapping(from) || !isMapping(to)) return false;
  const rest = Object.keys(from).filter((key) => key !== "id");
  const same = rest.filter((key) => isDeepStrictEqual(from[key], to[key])).length;
  return same > 0 && same * 2 >= rest.length;
}

/** For each entry of `after`, the position in `before` of the one it continues, or -1 for a new one. */
function matchEntries(before: unknown[], after: unknown[]): number[] {
  const taken = new Set<number>();
  const found = after.map(() => -1);
  const claim = (same: (from: unknown, to: unknown, at: number, i: number) => boolean) => {
    after.forEach((to, i) => {
      if (found[i] !== -1) return;
      const at = before.findIndex((from, j) => !taken.has(j) && same(from, to, j, i));
      if (at < 0) return;
      found[i] = at;
      taken.add(at);
    });
  };
  claim((from, to) => isDeepStrictEqual(from, to));
  claim((from, to) => idOf(to) !== undefined && idOf(from) === idOf(to));
  // What is left was edited where it stands.
  claim((from, to, j, i) => i === j && isMapping(from) === isMapping(to) && (idOf(from) === undefined || renamed(from, to)));
  return found;
}

const itemPlace = (context: Context, dash: number): Place => ({
  after: dash + 1,
  column: columnOf(context.text, dash),
  item: true,
  inFlow: false,
});

/** The dash of each entry of a block list. */
function dashes(context: Context, node: YAMLSeq): number[] {
  const { text } = context;
  const column = columnOf(text, rangeOf(node)[0]);
  const found = [rangeOf(node)[0]];
  let from = nextLine(text, contentEnd(context, node.items[0], rangeOf(node)[0] + 1));
  for (let at = 1; at < node.items.length; at++) {
    while (from < text.length && !(text.slice(from, from + column).trim() === "" && text[from + column] === "-")) from = nextLine(text, from);
    found.push(from + column);
    from = nextLine(text, contentEnd(context, node.items[at], from + column + 1));
  }
  return found;
}

function applyEdits(text: string, edits: Edit[], from = 0, to = text.length): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let result = "";
  let cursor = from;
  for (const edit of ordered) {
    if (edit.start < cursor) throw new ConfigDocumentError("config.yaml was not changed: this change could not be written without disturbing other settings. Edit the file by hand.");
    result += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + text.slice(cursor, to);
}

/** A block list whose entries moved, went or arrived: each entry's lines, comments above it included, travel with it. */
function rebuildSeq(context: Context, node: YAMLSeq, before: unknown[], after: unknown[], matches: number[]): Edit {
  const { text } = context;
  const marks = dashes(context, node);
  const ends = node.items.map((item, at) => nextLine(text, contentEnd(context, item, marks[at]! + 1)));
  const top = lineStart(text, marks[0]!);
  const starts = ends.map((_, at) => (at === 0 ? top : ends[at - 1]!));
  const column = columnOf(text, marks[0]!);

  node.items.forEach((item, at) => { if (!matches.includes(at)) forget(context, item); });
  const pieces = after.map((value, i) => {
    const at = matches[i]!;
    if (at < 0) return `${blockText(context, [value], column)}\n`;
    const edits = editValue(context, node.items[at], before[at], value, itemPlace(context, marks[at]!));
    return applyEdits(text, edits, starts[at]!, ends[at]!);
  });
  return { start: top, end: ends.at(-1)!, text: pieces.join("") };
}

/** A list's entries before and after, and which continues which. */
interface ListChange {
  before: unknown[];
  after: unknown[];
  matches: number[];
}

function editFlowSeq(context: Context, node: YAMLSeq, change: ListChange, place: Place): Edit[] {
  const { before, after, matches } = change;
  const reordered = matches.some((at, i) => at >= 0 && matches.slice(0, i).some((earlier) => earlier > at));
  const inserted = matches.some((at, i) => at < 0 && matches.slice(i + 1).some((later) => later >= 0));
  if (reordered || inserted || (node.items.length === 0 && !place.inFlow)) return replaceValue(context, node, after, place);

  const span = (item: unknown): [number, number] => [rangeOf(item)[0], contentEnd(context, item, rangeOf(item)[0])];
  const edits: Edit[] = [];
  node.items.forEach((item, at) => {
    const i = matches.indexOf(at);
    if (i < 0) forget(context, item);
    else edits.push(...editValue(context, item, before[at], after[i], { after: rangeOf(item)[0], column: place.column, item: true, inFlow: true }));
  });
  const removed = node.items.map((_, at) => !matches.includes(at));
  const added = after.filter((_, i) => matches[i]! < 0).map((value) => flowText([value]).slice(1, -1));
  return [...edits, ...editFlow(context.text, node, { spans: node.items.map(span), removed, added })];
}

/** `[]` goes beside the key and the entries' lines go, so the comments above the list stay. */
function emptySeq(context: Context, node: YAMLSeq, place: Place): Edit[] {
  node.items.forEach((item) => forget(context, item));
  const end = nextLine(context.text, contentEnd(context, node.items.at(-1), rangeOf(node)[0]));
  return [{ start: place.after, end: place.after, text: " []" }, { start: lineStart(context.text, rangeOf(node)[0]), end, text: "" }];
}

/** Each entry is edited where it stands. */
function editEntries(context: Context, node: YAMLSeq, { before, after }: ListChange): Edit[] {
  const marks = node.items.length ? dashes(context, node) : [];
  return node.items.flatMap((item, at) => editValue(context, item, before[at], after[at], itemPlace(context, marks[at]!)));
}

function editBlockSeq(context: Context, node: YAMLSeq, change: ListChange, place: Place): Edit[] {
  const { before, after, matches } = change;
  if (before.length === after.length && matches.every((at, i) => at === i)) return editEntries(context, node, change);
  if (!startsLine(context.text, rangeOf(node)[0])) return replaceValue(context, node, after, place);
  if (after.length) return [rebuildSeq(context, node, before, after, matches)];
  const beside = !place.item && !node.anchor && place.after > 0;
  return beside ? emptySeq(context, node, place) : replaceValue(context, node, after, place);
}

function editSeq(context: Context, node: YAMLSeq, before: unknown[], after: unknown[], place: Place): Edit[] {
  if (node.items.length !== before.length) return isDeepStrictEqual(before, after) ? [] : replaceValue(context, node, after, place);
  const change: ListChange = { before, after, matches: matchEntries(before, after) };
  return node.flow ? editFlowSeq(context, node, change, place) : editBlockSeq(context, node, change, place);
}

/* ── The document ─────────────────────────────────────────────────────────── */

/** The indentation the file uses, so what is added looks like what is there. */
function layoutOf(document: YAML.Document, text: string): { indent: number; indentSequences: boolean } {
  let indent: number | undefined;
  let indentSequences: boolean | undefined;
  YAML.visit(document, {
    Pair: (_key, pair) => {
      const value = pair.value as YAMLMap | YAMLSeq | null;
      if (!(isMap(value) || isSeq(value)) || value.flow || value.items.length === 0) return;
      const step = columnOf(text, rangeOf(value)[0]) - columnOf(text, pairStart(pair as AnyPair));
      if (isMap(value) && step > 0) indent ??= step;
      if (isSeq(value)) indentSequences ??= step > 0;
    },
  });
  return { indent: indent ?? 2, indentSequences: indentSequences ?? true };
}

function spliced(text: string, current: unknown, wanted: unknown, label: string, quoting: jsYaml.DumpOptions): string {
  // Nothing but comments: what is wanted goes after them.
  if (current === undefined || current === null) return `${text}${jsYaml.dump(wanted, { ...quoting, noRefs: true, lineWidth: -1 })}`;
  const document = YAML.parseDocument(text);
  if (document.errors.length) throw new ConfigDocumentError(`${label} is not valid YAML, so it was not overwritten: ${document.errors[0]!.message}`);
  const context: Context = { text, ...layoutOf(document, text), quoting, anchors: new Map() };
  const root: Place = { after: 0, column: -context.indent, item: false, inFlow: false };
  return applyEdits(text, editValue(context, document.contents, current, wanted, root));
}

/** The text with `\n` endings, no byte order mark and a final newline, and the way back. */
function normalised(raw: string): { text: string; restore: (result: string) => string } {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const windows = raw.includes("\r\n");
  const bare = raw.slice(bom.length).replaceAll("\r\n", "\n");
  const unterminated = bare !== "" && !bare.endsWith("\n");
  const restore = (result: string): string => {
    const ended = unterminated ? result.replace(/\n$/, "") : result;
    return bom + (windows ? ended.replaceAll("\n", "\r\n") : ended);
  };
  return { text: unterminated ? `${bare}\n` : bare, restore };
}

/** Both the file and what is wanted of it have to be a mapping of settings; an empty file is one with none yet. */
function assertSettings(current: unknown, wanted: unknown, label: string): void {
  const empty = current === undefined || current === null;
  if (!isMapping(wanted) || !(empty || isMapping(current))) throw new ConfigDocumentError(`${label} is not a mapping of settings, so it was not overwritten`);
}

/**
 * `raw` edited to say `wanted`: comments, key order and the formatting of everything unchanged are kept. Returns `raw`
 * itself when it says that already. Throws `ConfigDocumentError` when `raw` does not parse, or when the edited text would
 * not parse to exactly `wanted`.
 */
export function rewriteConfigText(raw: string, wanted: unknown, label = "config.yaml", quoting: jsYaml.DumpOptions = {}): string {
  const { text, restore } = normalised(raw);
  const current = readYaml(text, label);
  const target = asWritten(wanted);
  if (isDeepStrictEqual(current, target)) return raw;
  assertSettings(current, target, label);

  const result = spliced(text, current, target, label, quoting);
  if (!isDeepStrictEqual(readYaml(result, label), target)) {
    throw new ConfigDocumentError(`${label} was not changed: this change could not be written without disturbing other settings. Edit the file by hand.`);
  }
  return restore(result);
}
