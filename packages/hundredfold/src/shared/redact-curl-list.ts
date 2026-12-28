/**
 * Curl's `-u` where the command is a list of arguments, as `["curl", "-u", "name:password"]`, or a `curl` with a list
 * of its own, as `spawn("curl", ["-u", "name:password"])`. The items are read one after another from the `curl`.
 */
import { FLAGS_BEFORE_USER } from "./redact-curl-words.js";

/** An item that is `curl`, or a path to it. */
const CURL_ITEM = /(?<!\\)(\\*)(["'])(?:[^"'\n]{0,256}[/\\])?curl(?:\.exe)?\1\2/gi;
/** What stands between two items, also with the line breaks that a string writes. */
const NEXT_ITEM = /(?:\s|\\+[nrt]){0,64},(?:\s|\\+[nrt]){0,64}/y;
/** The list of a `curl`'s arguments, where they are not in the list that names it. */
const ARGUMENT_LIST = /(?:(?:\\*["'])?args(?:\\*["'])?\s{0,8}[:=]\s{0,8})?\[(?:\s|\\+[nrt]){0,64}/y;
const QUOTED_ITEM = /[bBrRuUfF]{0,2}(\\*)(["'`])/y;
/** An item that is no string, as a variable or a number. */
const BARE_ITEM = /[^\s,"'`()[\]{}\\]{1,128}/y;
const ITEM_REACH = 8192;

/** `-u`, `--user`, or `-u` behind other flags: the next item is its value. */
const USER_ITEM = new RegExp(String.raw`^(?:-${FLAGS_BEFORE_USER}{0,24}u|--user)$`);
/** The same with the value in the item itself. */
const GLUED_ITEM = new RegExp(String.raw`^(?:-${FLAGS_BEFORE_USER}{0,24}u|--user=)`);

/** An item's text, as `[from, to)`, and where the item ends. A bare item has no text. */
interface Item {
  from: number;
  to: number;
  end: number;
}

/**
 * Where the text of a string from `from` ends, one whose quotes have `slashes` backslashes before them. A quote with
 * more is in the text, and one with fewer ends a string around this one. None where it does not end on its line.
 */
function textEnd(text: string, from: number, quote: string, slashes: number): number | undefined {
  const reach = Math.min(text.length, from + ITEM_REACH);
  for (let i = from; i < reach && text[i] !== "\n"; i += 1) {
    if (text[i] !== quote) continue;
    let start = i;
    while (text[start - 1] === "\\") start -= 1;
    if (i - start < slashes) return undefined;
    // The string's own backslashes come in pairs, at each level that it is escaped.
    if ((i - start - slashes) % (2 * (slashes + 1)) === 0) return i - slashes;
  }
  return undefined;
}

function readItem(text: string, at: number): Item | undefined {
  QUOTED_ITEM.lastIndex = at;
  const opening = QUOTED_ITEM.exec(text);
  if (opening) {
    const [all, slashes, quote] = opening;
    const from = at + all.length;
    const to = textEnd(text, from, quote, slashes.length);
    return to === undefined ? undefined : { from, to, end: to + slashes.length + 1 };
  }
  BARE_ITEM.lastIndex = at;
  return BARE_ITEM.test(text) ? { from: at, to: at, end: BARE_ITEM.lastIndex } : undefined;
}

/** Whether a value holds a password: something after its colon. */
function holdsPassword(value: string): boolean {
  const colon = value.indexOf(":");
  return colon >= 0 && colon < value.length - 1;
}

/** Adds what to hide of one argument, and tells whether the next one is a `-u` value. */
function readArgument(text: string, { from, to }: Item, isValue: boolean, spans: [number, number][]): boolean {
  const argument = text.slice(from, to);
  if (isValue) {
    if (holdsPassword(argument)) spans.push([from, to]);
    return false;
  }
  if (USER_ITEM.test(argument)) return true;
  const option = GLUED_ITEM.exec(argument)?.[0];
  if (option && holdsPassword(argument.slice(option.length))) spans.push([from + option.length, to]);
  return false;
}

/** Where the item after the one that ends at `at` starts. */
function nextItemStart(text: string, at: number, isFirst: boolean): number | undefined {
  NEXT_ITEM.lastIndex = at;
  if (!NEXT_ITEM.test(text)) return undefined;
  const start = NEXT_ITEM.lastIndex;
  if (!isFirst) return start;
  ARGUMENT_LIST.lastIndex = start;
  return ARGUMENT_LIST.test(text) ? ARGUMENT_LIST.lastIndex : start;
}

/** Reads the items that follow a `curl`, which ends at `from`, and returns where they end. */
function readArguments(text: string, from: number, spans: [number, number][]): number {
  let end = from;
  let isValue = false;
  for (let start = nextItemStart(text, end, true); start !== undefined; start = nextItemStart(text, end, false)) {
    const item = readItem(text, start);
    if (!item) break;
    isValue = readArgument(text, item, isValue, spans);
    end = item.end;
  }
  return end;
}

/** The passwords of curl's `-u` in every list of arguments in `text`, as ranges to hide. */
export function curlListSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let read = 0;
  for (const m of text.matchAll(CURL_ITEM)) {
    // One that was read as an argument of the `curl` before it.
    if (m.index >= read) read = readArguments(text, m.index + m[0].length, spans);
  }
  return spans;
}
