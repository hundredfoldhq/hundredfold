// Turns the text of config.yaml into the text that says `wanted`, by editing only what differs. Dumping the whole object
// loses every comment, the key order and the operator's formatting, so this splices the changed spans into the text as it
// stands. The result is then read back the way the gateway reads it: unless it parses to exactly `wanted`, nothing is
// returned and nothing should be written.

import { isDeepStrictEqual } from "node:util";
import jsYaml from "js-yaml";
import YAML, { isAlias, isCollection, isMap, isNode, isScalar, isSeq } from "yaml";
import type { Alias, CST, Node, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";
import { parseConfigYaml } from "./config-yaml.js";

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

/** What a change that has no safe place in the file is answered with. */
const cannotEdit = (label = "config.yaml"): ConfigDocumentError =>
  new ConfigDocumentError(`${label} was not changed: this change could not be written without disturbing other settings. Edit the file by hand.`);

interface Edit {
  start: number;
  end: number;
  text: string;
}

type Token = CST.SourceToken;

/** Where a value sits, which decides how a new one may be written there. */
interface Place {
  /** Just past the `:` or `-` that introduces the value; for an entry of a `[…]`, where the entry starts. */
  after: number;
  /** The column of the key or dash. Inside a flow collection, of the one that introduces the outermost. */
  column: number;
  /** Whether it follows a dash, where a block collection may start on the same line. */
  item: boolean;
  inFlow: boolean;
  /** What the parser read between the introduction and the value: an anchor, a tag, comments, line breaks. */
  tokens: Token[];
}

interface Context {
  text: string;
  document: YAML.Document;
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

const isMapping = (value: unknown): value is Mapping => !!value && typeof value === "object" && !Array.isArray(value);

const isGroup = (value: unknown): value is Mapping | unknown[] => Array.isArray(value) || isMapping(value);

const isEmptyGroup = (value: unknown): boolean => isGroup(value) && Object.keys(value).length === 0;

/** `wanted` as a YAML file can hold it: an absent key and an `undefined` one are the same thing on disk. */
export function asWritten(value: unknown): unknown {
  return value === undefined ? undefined : parseConfigYaml(jsYaml.dump(value, { noRefs: true, lineWidth: -1 }));
}

function readYaml(text: string, label: string): unknown {
  try {
    return parseConfigYaml(text);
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

/** Whether the line at `at` holds only a comment that is indented deeper than `column`. */
const isDeeperComment = (text: string, at: number, column: number): boolean => {
  const indent = /^( *)#/.exec(text.slice(at, nextLine(text, at)))?.[1];
  return indent !== undefined && indent.length > column;
};

/**
 * Just past the last line of what stands at `column` and whose own text stops at `end`. Comments below it that are indented
 * deeper are inside it (a setting commented out at the end of an entry), so they stay, move and go with it.
 */
function lastLine(text: string, end: number, column: number): number {
  let last = nextLine(text, end);
  for (let at = last; at < text.length; at = nextLine(text, at)) {
    if (isDeeperComment(text, at, column)) last = nextLine(text, at);
    else if (text.slice(at, nextLine(text, at)).trim() !== "") break;
  }
  return last;
}

/** Whether comments below `end` are inside what stands at `column`: a string written there as a block of lines would take them in. */
const hasCommentsInside = (text: string, end: number, column: number): boolean => lastLine(text, end, column) > nextLine(text, end);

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

/** What the parser read ahead of a key or an entry that belongs to it: `? `, an anchor, a tag. */
const ownTokens = (tokens: Token[]): Token[] => tokens.filter(({ type }) => type === "explicit-key-ind" || type === "anchor" || type === "tag");

const tokensOf = (pair: AnyPair): { start: Token[]; sep: Token[] } => {
  const token = pair.srcToken as { start?: Token[]; sep?: Token[] } | undefined;
  return { start: token?.start ?? [], sep: token?.sep ?? [] };
};

const pairStart = (pair: AnyPair): number => ownTokens(tokensOf(pair).start)[0]?.offset ?? rangeOf(pair.key)[0];

/** Just past the colon after a pair's key, or null for a key that stands alone (`{ a, b }`). */
function afterColon(pair: AnyPair): number | null {
  const colon = tokensOf(pair).sep.find(({ type }) => type === "map-value-ind");
  return colon ? colon.offset + 1 : null;
}

const endOf = (token: Token): number => token.offset + token.source.length;

/** Where what introduces a value stops, its anchor and tag included. */
const introducedAt = (after: number, tokens: Token[]): number => ownTokens(tokens).reduce((end, token) => Math.max(end, endOf(token)), after);

/** Where the last line of a block scalar stops. The blank lines after it are its own only when it says so (`|+`). */
function blockScalarEnd(text: string, start: number, end: number): number {
  const keeps = /^[|>][0-9]?\+/.test(text.slice(start));
  const last = text[end - 1] === "\n" ? end - 1 : end;
  return keeps ? last : start + text.slice(start, last).replace(/\n[\n]*$/, "").length;
}

const isBlockScalar = (node: Node): boolean => isScalar(node) && (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED");

/** Where a node's own text stops, leaving out the comments and blank lines that follow it. */
function contentEnd(context: Context, node: unknown, floor: number): number {
  if (!isNode(node)) return floor;
  if (isCollection(node) && !node.flow && node.items.length) {
    if (isMap(node)) return pairEnd(context, node.items.at(-1) as AnyPair);
    const last = entriesOf(node as YAMLSeq).at(-1)!;
    return contentEnd(context, last.node, introducedAt(last.after, last.tokens));
  }
  const [start, end] = rangeOf(node);
  // Nothing is written: the parser puts such a value past the spaces that follow.
  if (start === end) return floor;
  return isBlockScalar(node) ? blockScalarEnd(context.text, start, end) : Math.max(floor, trimmedEnd(context.text, start, end));
}

/** The entries of a list, each with where it is introduced and what was read ahead of it. */
function entriesOf(node: YAMLSeq): { node: unknown; dash: number; after: number; tokens: Token[] }[] {
  const items = (node.srcToken as { items?: { start: Token[]; key?: unknown; sep?: unknown; value?: unknown }[] } | undefined)?.items ?? [];
  const isEntry = (start: Token[], held: boolean) => (node.flow ? held || ownTokens(start).length > 0 : start.some(({ type }) => type === "seq-item-ind"));
  const starts = items.filter((item) => isEntry(item.start, !!(item.key || item.sep || item.value))).map((item) => item.start);
  return node.items.map((entry, at) => {
    const start = starts[at] ?? [];
    if (node.flow) return { node: entry, dash: -1, after: ownTokens(start)[0]?.offset ?? rangeOf(entry)[0], tokens: start.slice(start.findIndex(({ type }) => type === "comma") + 1) };
    const mark = start.findIndex(({ type }) => type === "seq-item-ind");
    return { node: entry, dash: start[mark]!.offset, after: start[mark]!.offset + 1, tokens: start.slice(mark + 1) };
  });
}

function pairEnd(context: Context, pair: AnyPair): number {
  const { sep } = tokensOf(pair);
  return contentEnd(context, pair.value, introducedAt(afterColon(pair) ?? rangeOf(pair.key)[1], sep));
}

/* ── Rendering ────────────────────────────────────────────────────────────── */

const flowText = (value: unknown): string => jsYaml.dump(value, { flowLevel: 0, noRefs: true, lineWidth: -1 }).trimEnd();

/** A value as an entry of a flow collection, where a comma or a bracket has to be quoted. */
const flowEntry = (value: unknown): string => flowText([value]).slice(1, -1);

const indented = (block: string, column: number): string =>
  block.split("\n").map((line) => (line ? " ".repeat(column) + line : line)).join("\n");

/** Whether a string reads best, and unambiguously, as a block of lines: not where blanks at either end would count. */
const fitsBlock = (value: string): boolean => !/^\s|[^\S\n]\n|\n\s*\n$|[^\S\n]$/.test(value);

/** Whether every string of several lines in `value` can be written as a block, whatever blank lines come to stand below it. */
function blocksFit(value: unknown): boolean {
  if (typeof value === "string") return !value.includes("\n") || fitsBlock(value);
  return !isGroup(value) || Object.values(value).every(blocksFit);
}

const hasLines = (value: unknown): boolean => (typeof value === "string" ? value.includes("\n") : isGroup(value) && Object.values(value).some(hasLines));

/** A non-empty collection in block style, every line starting at `column`. A comment `below` could be read as part of a string of lines. */
function blockText(context: Context, value: unknown, column: number, below = false): string {
  const flowLevel = blocksFit(value) && !(below && hasLines(value)) ? -1 : 1;
  const block = jsYaml.dump(value, { ...context.quoting, flowLevel, indent: context.indent, noArrayIndent: !context.indentSequences, noRefs: true, lineWidth: -1 });
  return indented(block.trimEnd(), column);
}

/** `value` in the quotes `previous` has, or null when it has none or they cannot hold it. */
function inQuotesOf(previous: unknown, value: string): string | null {
  const style = isScalar(previous) ? (previous as Scalar).type : undefined;
  if (style === "QUOTE_DOUBLE") return JSON.stringify(value);
  // Single quotes hold no control characters, which all sort before a space.
  return style === "QUOTE_SINGLE" && [...value].every((char) => char >= " ") ? `'${value.replaceAll("'", "''")}'` : null;
}

/** A scalar (or an empty collection) as it follows a key or a dash, quoted the way the value it replaces was. */
function scalarText(context: Context, value: unknown, previous: unknown, place: Pick<Place, "column" | "inFlow"> & { commented: boolean }): string {
  if (typeof value !== "string") return flowText(value);
  const quoted = inQuotesOf(previous, value);
  if (quoted !== null) return quoted;
  if (place.inFlow) return flowEntry(value);
  // A comment after a block would be read as part of it.
  if (value.includes("\n") && (place.commented || !fitsBlock(value))) return JSON.stringify(value);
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

/** What is being replaced, and what stands between it and its key or dash. */
interface Span {
  /** Whether a value is written at all, rather than only introduced. */
  present: boolean;
  start: number;
  end: number;
  /** ` &name`, which stays on the new value. */
  anchor: string;
  /** A tag says what the old value was, so it goes with it. */
  tagged: boolean;
  /** Where the anchor and tag stop. */
  introduced: number;
  /** The comment on the introducing line, ahead of a value written below it. */
  comment?: string;
  /** Whether the value is on the introducing line. */
  sameLine: boolean;
  /** The comment beside a `|` or `>`, ahead of the lines it introduces. */
  header?: string;
}

const headerComment = (node: unknown): string | undefined =>
  (isScalar(node) ? (node.srcToken as { props?: Token[] } | undefined)?.props : undefined)?.find(({ type }) => type === "comment")?.source;

/** The old value is dropped, and its anchor now stands for the new one. */
function spanOf(context: Context, node: unknown, value: unknown, { after, tokens }: Place): Span {
  forget(context, node);
  const anchor = isNode(node) ? (node as { anchor?: string }).anchor : undefined;
  if (anchor) context.anchors.set(anchor, value);
  const introduced = introducedAt(after, tokens);
  const start = isNode(node) ? rangeOf(node)[0] : introduced;
  const end = contentEnd(context, node, introduced);
  const present = isNode(node) && end > start;
  const newline = tokens.findIndex(({ type }) => type === "newline");
  const comment = (newline < 0 ? tokens : tokens.slice(0, newline)).find(({ type }) => type === "comment")?.source;
  const tagged = tokens.some(({ type }) => type === "tag");
  return { present, start: present ? start : introduced, end: present ? end : introduced, anchor: anchor ? ` &${anchor}` : "", tagged, introduced, comment, sameLine: newline < 0, header: headerComment(node) };
}

const spaced = (comment: string | undefined): string => (comment ? ` ${comment}` : "");

/** `end`, or the end of the line when only spaces are left on it. */
const pastBlanks = (text: string, end: number): number => end + /^(?:[ \t]+(?=\n))?/.exec(text.slice(end, nextLine(text, end)))![0].length;

/** The comment that follows `end` on its line. */
const commentAfter = (text: string, end: number): string | undefined => /^[ \t]+(#.*)/.exec(text.slice(end, nextLine(text, end)))?.[1];

function replaceInFlow(context: Context, node: unknown, value: unknown, span: Span, place: Place): Edit[] {
  const rendered = scalarText(context, value, node, { ...place, commented: false });
  const entry = isGroup(value) ? flowEntry(value) : rendered;
  if (span.present && !span.tagged) return [{ start: span.start, end: span.end, text: entry }];
  // An entry of a `[…]` starts where its anchor or tag does; a pair's value comes after a colon and a space.
  const lead = place.item ? span.anchor.trimStart() : span.anchor;
  return [{ start: place.after, end: span.end, text: `${lead}${place.item && !lead ? "" : " "}${entry}` }];
}

/** A scalar, or an empty collection, goes on the introducing line. */
function replaceWithScalar(context: Context, node: unknown, value: unknown, span: Span, place: Place): Edit[] {
  const { text } = context;
  const end = pastBlanks(text, span.end);
  const beside = commentAfter(text, span.end) !== undefined || hasCommentsInside(text, span.end, place.column);
  // One scalar takes the place of another, on whichever line that is.
  if (span.present && !span.tagged && (span.sameLine || !isCollection(node))) {
    const commented = beside || span.header !== undefined;
    return [{ start: span.start, end, text: `${scalarText(context, value, node, { ...place, commented })}${spaced(span.header)}` }];
  }
  // Nothing was written here (`key:   # hint`), or it was on the lines below, or a tag has to go: it goes in beside the key.
  const moved = span.present && !span.sameLine ? span.comment : span.header;
  const rendered = scalarText(context, value, node, { ...place, commented: beside || moved !== undefined });
  return [{ start: place.after, end, text: `${span.anchor} ${rendered}${spaced(moved)}` }];
}

/** A collection with something in it goes on the lines below. */
function replaceWithBlock(context: Context, value: unknown, span: Span, place: Place): Edit[] {
  const { text } = context;
  const below = hasCommentsInside(text, span.end, place.column);
  const block = blockText(context, value, place.column + stepOf(context, value, place), below);
  const lineEnd = nextLine(text, span.end) - 1;
  const after = commentAfter(text, span.end);
  // Nothing was written here: the block goes under the introducing line, which keeps its comment as it is.
  const bare = !span.present && !span.tagged;
  if (bare) return [{ start: after ? lineEnd : span.end, end: lineEnd, text: `\n${block}` }];
  if (startsOnDash(span, place) && !after) return [{ start: span.start, end: pastBlanks(text, span.end), text: blockText(context, value, columnOf(text, span.start), below).trimStart() }];
  // A comment that shared the line with the old value moves up beside the key.
  const comment = span.sameLine ? after ?? span.header : span.comment;
  return [{ start: place.after, end: after ? lineEnd : pastBlanks(text, span.end), text: `${span.anchor}${spaced(comment)}\n${block}` }];
}

/** How much further in than its key or dash a collection starts. */
const stepOf = (context: Context, value: unknown, place: Place): number => (Array.isArray(value) && !context.indentSequences && !place.item ? 0 : context.indent);

/** Whether a value is on the line of its dash, with no anchor or tag between. */
const startsOnDash = (span: Span, place: Place): boolean => place.item && span.present && span.sameLine && span.introduced === place.after;

/** Write `value` over whatever stands at `place`, keeping an anchor and a comment on the introducing line. */
function replaceValue(context: Context, node: unknown, value: unknown, place: Place): Edit[] {
  const span = spanOf(context, node, value, place);
  if (place.inFlow) return replaceInFlow(context, node, value, span, place);
  const onTheLine = !isGroup(value) || isEmptyGroup(value);
  return onTheLine ? replaceWithScalar(context, node, value, span, place) : replaceWithBlock(context, value, span, place);
}

function editAlias(context: Context, alias: Alias, value: unknown, place: Place): Edit[] {
  const anchored = context.anchors.get(alias.source);
  if (anchored !== GONE && isDeepStrictEqual(anchored, value)) return [];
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

/** What a mapping written out under a `<<` holds, or null when an alias in it leaves that open. */
function writtenOut(context: Context, source: unknown): Mapping | null {
  if (!isMap(source)) return null;
  let aliased = false;
  YAML.visit(source as YAMLMap, { Alias: () => { aliased = true; } });
  const value: unknown = aliased ? null : source.toJS(context.document);
  return isMapping(value) ? value : null;
}

/** What the `<<` keys of a mapping will bring in once saved, or null when that cannot be told. */
function inherited(context: Context, merges: AnyPair[]): Mapping | null {
  const sources = merges.flatMap((pair) => (isSeq(pair.value) ? (pair.value as YAMLSeq).items : [pair.value]));
  let result: Mapping = {};
  for (const source of sources.reverse()) {
    const value = isAlias(source) ? context.anchors.get((source as Alias).source) : writtenOut(context, source);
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
function editFlowLines(text: string, { spans, removed, added }: FlowChange, column: number): Edit[] {
  const edits = spans.flatMap(([start, end], at) => (removed[at] ? [{ start: lineStart(text, start), end: nextLine(text, end), text: "" }] : []));
  if (added.length === 0) return edits;
  const [start, end] = spans.at(-1)!;
  if (!removed.at(-1) && !/^\s*,/.test(text.slice(end))) edits.push({ start: end, end, text: commaAt(text, end) });
  const at = nextLine(text, end);
  // Past the key or dash that holds the collection, or it reads as a new entry beside it.
  const beside = Math.max(/^ */.exec(text.slice(lineStart(text, start)))![0].length, column) + 2;
  const indent = startsLine(text, start) ? columnOf(text, start) : beside;
  edits.push({ start: at, end: at, text: added.map((entry) => `${" ".repeat(indent)}${entry},\n`).join("") });
  return edits;
}

/** Whether the collection can be edited line by line, which leaves every comment with its entry. */
function editsByLine(text: string, { spans, removed }: FlowChange, node: unknown): boolean {
  const last = spans.at(-1);
  if (!last || lineStart(text, rangeOf(node)[1] - 1) <= last[1]) return false;
  return spans.every((span, at) => !removed[at] || hasOwnLine(text, span));
}

/** A comma as it follows the entry that stops at `end`: with a space where the entry ends in a tag or anchor, which would take it in. */
const commaAt = (text: string, end: number): string => (/(?:^|[\s,:[{])[!&][^\s,[\]{}]*$/.test(text.slice(lineStart(text, end), end)) ? " ," : ",");

/** The end of a `{…}` or `[…]` collection from the entry at `first` on, all of which go, with `added` in their place. */
function editFlowTail(text: string, { spans, added }: FlowChange, first: number): Edit {
  const [start, end] = [spans[first]![0], spans.at(-1)![1]];
  const before = first > 0 ? spans[first - 1]![1] : undefined;
  // The comma before goes too, unless the comment of the entry before stands after it.
  if (before !== undefined && !text.slice(before, start).includes("#")) {
    return { start: before, end, text: added.length ? `${commaAt(text, before)} ${added.join(", ")}` : "" };
  }
  const comma = added.length ? 0 : /^(?:\s*,)?/.exec(text.slice(end))![0].length;
  return { start, end: end + comma, text: added.join(", ") };
}

/** Cut entries out of a `{…}` or `[…]` collection and add others at its end, commas included. */
function editFlow(text: string, node: unknown, change: FlowChange, column: number): Edit[] {
  if (editsByLine(text, change, node)) return editFlowLines(text, change, column);
  const { spans, added } = change;
  const gone = new Set(change.removed.flatMap((removed, at) => (removed ? [at] : [])));
  const edits = runs([...spans.keys()], gone).map(([first, last]) =>
    last < spans.length - 1 ? { start: spans[first]![0], end: spans[last + 1]![0], text: "" } : editFlowTail(text, change, first));
  if (added.length === 0 || change.removed.at(-1)) return edits;
  const at = spans.length ? spans.at(-1)![1] : rangeOf(node)[0] + 1;
  return [...edits, { start: at, end: at, text: `${spans.length ? `${commaAt(text, at)} ` : ""}${added.join(", ")}` }];
}

/** Take the lines of removed pairs out of a block mapping, with the comments inside them and not those above them. */
function removePairs(context: Context, pairs: AnyPair[], removed: Set<AnyPair>): Edit[] {
  const { text } = context;
  return runs(pairs, removed).map(([first, last]) => {
    const start = pairStart(pairs[first]!);
    const end = lastLine(text, pairEnd(context, pairs[last]!), columnOf(text, start));
    if (startsLine(text, start)) return { start: lineStart(text, start), end, text: "" };
    // The first key of a list entry shares its line with the dash: the next key moves up to it, unless a comment is between.
    const next = pairs[last + 1];
    const commented = next && text.slice(end, pairStart(next)).trim() !== "";
    if (commented) return { start: trimmedEnd(text, 0, start), end: end - 1, text: "" };
    return next ? { start, end: pairStart(next), text: "" } : { start, end, text: "" };
  });
}

function editFlowMap(context: Context, node: YAMLMap, change: MapChange, after: Mapping, place: Place): Edit[] {
  if (node.items.length === 0 && change.added.length && !place.inFlow) return replaceValue(context, node, after, place);
  const span = (pair: AnyPair): [number, number] => [pairStart(pair), pairEnd(context, pair)];
  const added = change.added.map(([key, value]) => flowText({ [key]: value }).slice(1, -1));
  const pairs = node.items as AnyPair[];
  return editFlow(context.text, node, { spans: pairs.map(span), removed: pairs.map((pair) => change.removed.has(pair)), added }, place.column);
}

function editBlockMap(context: Context, node: YAMLMap, change: MapChange, after: Mapping, place: Place): Edit[] {
  const pairs = node.items as AnyPair[];
  const allGone = change.removed.size === pairs.length;
  // `{}` goes beside the key, so the comments that stood among the removed lines stay where they are.
  const braces = allGone && change.added.length === 0 && !place.item && ownTokens(place.tokens).length === 0 && place.after > 0 && startsLine(context.text, pairStart(pairs[0]!));
  if (allGone && !braces) return replaceValue(context, node, after, place);
  const edits = removePairs(context, pairs, change.removed);
  if (braces) edits.push({ start: place.after, end: place.after, text: " {}" });
  if (change.added.length) {
    const column = columnOf(context.text, pairStart(pairs[0]!));
    const at = lastLine(context.text, pairEnd(context, pairs.at(-1)!), column);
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
    // Inside a flow collection, what counts is still the key or dash that holds the outermost one.
    const column = inFlow ? place.column : columnOf(context.text, pairStart(pair));
    const after = afterColon(pair);
    if (after === null) return editLoneKey(pair, values.after[key], inFlow ? null : column);
    const { sep } = tokensOf(pair);
    const tokens = sep.slice(sep.findIndex(({ type }) => type === "map-value-ind") + 1);
    return editValue(context, pair.value, values.before[key], values.after[key], { after, column, item: false, inFlow, tokens });
  });
}

/** `{ a }` and `? a` hold null under a key with no colon: a value brings one, on a line of its own after a `?`. */
function editLoneKey(pair: AnyPair, value: unknown, column: number | null): Edit[] {
  if (value === null) return [];
  const [, end] = rangeOf(pair.key);
  return [{ start: end, end, text: `${column === null ? "" : `\n${" ".repeat(column)}`}: ${flowEntry(value)}` }];
}

function editMap(context: Context, node: YAMLMap, before: Mapping, after: Mapping, place: Place): Edit[] {
  const change = mapChange(context, node, after);
  if (!change) return replaceMap(context, node, before, after, place);

  const sameKeys = change.removed.size === 0 && change.added.length === 0;
  // `[a: 1]` holds a mapping without braces, which has no room for another key.
  if (!sameKeys && node.flow && context.text[rangeOf(node)[0]] !== "{") return replaceValue(context, node, after, place);
  const edits = editKept(context, node, change, { before, after }, place);
  if (sameKeys) return edits;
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
  // Alike at either end first, so that of several equal entries the one that stayed where it was is kept.
  const shift = before.length - after.length;
  const alike = (at: number, i: number): boolean => at >= 0 && at < before.length && isDeepStrictEqual(before[at], after[i]);
  const head = after.findIndex((_, i) => !alike(i, i));
  const tail = after.map((_, i) => alike(i + shift, i)).lastIndexOf(false);
  claim((_from, _to, at, i) => at === i && (head < 0 || i < head));
  claim((_from, _to, at, i) => at === i + shift && i > tail);
  claim((from, to) => isDeepStrictEqual(from, to));
  claim((from, to) => idOf(to) !== undefined && idOf(from) === idOf(to));
  // What is left was edited where it stands.
  claim((from, to, j, i) => i === j && (!isMapping(from) || isMapping(to)) && (idOf(from) === undefined || renamed(from, to)));
  return found;
}

const itemPlace = (context: Context, { dash, after, tokens }: { dash: number; after: number; tokens: Token[] }): Place => ({
  after,
  column: columnOf(context.text, dash),
  item: true,
  inFlow: false,
  tokens,
});

function applyEdits(text: string, edits: Edit[], from = 0, to = text.length): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let result = "";
  let cursor = from;
  for (const edit of ordered) {
    if (edit.start < cursor) throw cannotEdit();
    result += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return result + text.slice(cursor, to);
}

/** A block list whose entries moved, went or arrived: each entry's lines, comments above it included, travel with it. */
function rebuildSeq(context: Context, node: YAMLSeq, { before, after, matches }: ListChange): Edit {
  const { text } = context;
  const entries = entriesOf(node);
  const first = entries[0]!.dash;
  const column = columnOf(text, first);
  // A list that starts beside another dash (`- - a`) shares that line with it.
  const beside = !startsLine(text, first);
  const top = beside ? first : lineStart(text, first);
  const ends = entries.map((entry) => lastLine(text, contentEnd(context, entry.node, introducedAt(entry.after, entry.tokens)), column));
  const starts = ends.map((_, at) => (at === 0 ? top : ends[at - 1]!));

  entries.forEach((entry, at) => { if (!matches.includes(at)) forget(context, entry.node); });
  const pieces = after.map((value, i) => {
    const at = matches[i]!;
    if (at < 0) return `${blockText(context, [value], column)}\n`;
    const edits = editValue(context, entries[at]!.node, before[at], value, itemPlace(context, entries[at]!));
    return `${beside && at === 0 ? " ".repeat(column) : ""}${applyEdits(text, edits, starts[at]!, ends[at]!)}`;
  });
  const lines = pieces.join("");
  // What comes to stand beside the other dash gives up its indentation, or goes below when a comment is above it.
  const besideDash = lines.slice(0, column).trim() === "" && lines[column] === "-" ? lines.slice(column) : `\n${lines}`;
  return { start: top, end: ends.at(-1)!, text: beside ? besideDash : lines };
}

/** A list's entries before and after, and which continues which. */
interface ListChange {
  before: unknown[];
  after: unknown[];
  matches: number[];
}

/** In a `[…]`, whatever else changed was changed where it stands: there are no lines of its own that a new entry would need. */
function inPlace({ before, after, matches }: ListChange): number[] {
  return before.length === after.length ? matches.map((at, i) => (at < 0 && !matches.includes(i) ? i : at)) : matches;
}

function editFlowSeq(context: Context, node: YAMLSeq, change: ListChange, place: Place): Edit[] {
  const { before, after, matches } = change;
  if (node.items.length === 0 && !place.inFlow) return replaceValue(context, node, after, place);

  const entries = entriesOf(node);
  const spans = entries.map((entry): [number, number] => [entry.after, contentEnd(context, entry.node, introducedAt(entry.after, entry.tokens))]);
  const editsOf = (at: number, value: unknown): Edit[] => {
    const { node: entry, after: start, tokens } = entries[at]!;
    return editValue(context, entry, before[at], value, { after: start, column: place.column, item: true, inFlow: true, tokens });
  };
  if (isShuffled(matches)) {
    const [start, end] = [spans[0]![0], spans.at(-1)![1]];
    // An anchor has to stay ahead of its aliases, so a list with either is written out whole.
    if (/[&*!]/.test(context.text.slice(start, end))) return replaceValue(context, node, after, place);
    const pieces = after.map((value, i) => (matches[i]! < 0 ? flowEntry(value) : applyEdits(context.text, editsOf(matches[i]!, value), ...spans[matches[i]!]!)));
    return [{ start, end, text: pieces.join(", ") }];
  }
  const edits = entries.flatMap((entry, at) => {
    const i = matches.indexOf(at);
    if (i < 0) forget(context, entry.node);
    return i < 0 ? [] : editsOf(at, after[i]);
  });
  const removed = node.items.map((_, at) => !matches.includes(at));
  const added = after.filter((_, i) => matches[i]! < 0).map(flowEntry);
  return [...edits, ...editFlow(context.text, node, { spans, removed, added }, place.column)];
}

/** Whether entries changed order, or a new one came to stand before a kept one. */
function isShuffled(matches: number[]): boolean {
  return matches.some((at, i) => (at < 0 ? matches.slice(i + 1).some((later) => later >= 0) : matches.slice(0, i).some((earlier) => earlier > at)));
}

/** `[]` goes beside the key and the entries' lines go, so the comments above the list stay. */
function emptySeq(context: Context, node: YAMLSeq, place: Place): Edit[] {
  node.items.forEach((item) => forget(context, item));
  const end = lastLine(context.text, contentEnd(context, node, rangeOf(node)[0]), columnOf(context.text, rangeOf(node)[0]));
  return [{ start: place.after, end: place.after, text: " []" }, { start: lineStart(context.text, rangeOf(node)[0]), end, text: "" }];
}

/** Each entry is edited where it stands. */
function editEntries(context: Context, node: YAMLSeq, { before, after }: ListChange): Edit[] {
  return entriesOf(node).flatMap((entry, at) => editValue(context, entry.node, before[at], after[at], itemPlace(context, entry)));
}

function editBlockSeq(context: Context, node: YAMLSeq, change: ListChange, place: Place): Edit[] {
  const { before, after, matches } = change;
  if (before.length === after.length && matches.every((at, i) => at === i)) return editEntries(context, node, change);
  if (after.length) return [rebuildSeq(context, node, change)];
  const beside = !place.item && ownTokens(place.tokens).length === 0 && place.after > 0;
  return beside ? emptySeq(context, node, place) : replaceValue(context, node, after, place);
}

function editSeq(context: Context, node: YAMLSeq, before: unknown[], after: unknown[], place: Place): Edit[] {
  if (node.items.length !== before.length) {
    // The two parsers read this layout differently (a bare `-` at the end of a nested list), so there is no telling what is where.
    if (isDeepStrictEqual(before, after)) return [];
    throw cannotEdit();
  }
  if (before.length === 0 && after.length === 0) return [];
  const change: ListChange = { before, after, matches: matchEntries(before, after) };
  return node.flow ? editFlowSeq(context, node, { before, after, matches: inPlace(change) }, place) : editBlockSeq(context, node, change, place);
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

/** The edits that make `text`, which holds `current`, say `wanted`. */
function editsFor(text: string, wanted: unknown, label: string, quoting: jsYaml.DumpOptions): Edit[] {
  const current = readYaml(text, label);
  // Nothing but comments: what is wanted goes after them.
  if (current === undefined || current === null) return [{ start: text.length, end: text.length, text: jsYaml.dump(wanted, { ...quoting, noRefs: true, lineWidth: -1 }) }];
  const document = YAML.parseDocument(text, { keepSourceTokens: true });
  if (document.errors.length) throw new ConfigDocumentError(`${label} is not valid YAML, so it was not overwritten: ${document.errors[0]!.message}`);
  const context: Context = { text, document, ...layoutOf(document, text), quoting, anchors: new Map() };
  const root: Place = { after: 0, column: -context.indent, item: false, inFlow: false, tokens: [] };
  return editValue(context, document.contents, current, wanted, root);
}

/**
 * `raw` as the edits see it, with `\n` endings, no byte order mark and a final newline, and a way to make those edits in
 * `raw` itself, so that no line they do not touch is written again.
 */
function normalised(raw: string): { text: string; apply: (edits: Edit[]) => string } {
  const bom = raw.startsWith("\uFEFF") ? 1 : 0;
  const bare = raw.slice(bom).replaceAll("\r\n", "\n");
  const unterminated = bare !== "" && !bare.endsWith("\n");
  // Where each `\r` was taken out, as a position in `bare`.
  const returns = [...raw.slice(bom).matchAll(/\r\n/g)].map((match, before) => match.index - before);
  const newline = returns.length * 2 > bare.split("\n").length - 1 ? "\r\n" : "\n";
  const inRaw = (at: number): number => bom + Math.min(at, bare.length) + returns.filter((position) => position < at).length;
  const ended = ({ start, end, text }: Edit): Edit => {
    // The final newline is not in the file: what goes after it brings it along, and nothing else leaves one behind.
    const lines = unterminated && end > bare.length ? `${start > bare.length ? "\n" : ""}${text.replace(/\n$/, "")}` : text;
    return { start: inRaw(start), end: inRaw(end), text: lines.replaceAll("\n", newline) };
  };
  return { text: unterminated ? `${bare}\n` : bare, apply: (edits) => applyEdits(raw, edits.map(ended)) };
}

/** Both the file and what is wanted of it have to be a mapping of settings; an empty file is one with none yet. */
function assertSettings(current: unknown, wanted: unknown, label: string): void {
  const empty = current === undefined || current === null;
  if (!isMapping(wanted) || !(empty || isMapping(current))) throw new ConfigDocumentError(`${label} is not a mapping of settings, so it was not overwritten`);
}

/**
 * Whether `text` says exactly `wanted`. Both parsers are asked: js-yaml is how the gateway reads the file, and `yaml`, which
 * is stricter about indentation, is how the next save will.
 */
function says(text: string, wanted: unknown): boolean {
  try {
    return isDeepStrictEqual(parseConfigYaml(text), wanted) && YAML.parseDocument(text).errors.length === 0;
  } catch {
    return false;
  }
}

/**
 * `raw` edited to say `wanted`: comments, key order and the formatting of everything unchanged are kept. Returns `raw`
 * itself when it says that already. Throws `ConfigDocumentError` when `raw` does not parse, or when the edited text would
 * not parse to exactly `wanted`.
 */
export function rewriteConfigText(raw: string, wanted: unknown, label = "config.yaml", quoting: jsYaml.DumpOptions = {}): string {
  const current = readYaml(raw, label);
  const target = asWritten(wanted);
  if (isDeepStrictEqual(current, target)) return raw;
  assertSettings(current, target, label);

  const { text, apply } = normalised(raw);
  const result = apply(editsFor(text, target, label, quoting));
  if (!says(result, target)) {
    throw cannotEdit(label);
  }
  return result;
}
