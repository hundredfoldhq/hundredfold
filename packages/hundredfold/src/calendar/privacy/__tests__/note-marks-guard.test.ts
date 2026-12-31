import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BEHIND_CALLS, BEHIND_UNNAMED, BEHIND_WORDS, BEHIND_WRITERS, BOARD_QUESTION_USES, BOARD_QUESTIONS, CHAT_CALLS, CHAT_PATHS,
} from "./chat-words-paths.js";

/**
 * A note marks chats on an instance with no private board, where every check of the board question does nothing. No call can
 * return "nobody forgot to ask", so the source is read (specs/025-notes-canvas, P8).
 *
 * What this cannot see: another call in a file already listed for it; a chat's words or title read with SQL, handed in as an
 * argument, or carried by a live frame under another key than `sessionId`; a call through another name; and whether what a
 * line of the list says is true, which the behaviour tests hold for the places they drive.
 *
 * Nor, for who is behind a chat: arguments built somewhere else and handed on in a variable (each such call is listed, and the
 * object it hands on is checked by nobody); whether the people a call names are the right ones, or are written first; a second
 * writer of words in a file already listed for one, where one call replaces another; words given to a running engine directly,
 * past the queue (steering, typing into a terminal); and anything written outside this package. A chat nobody was recorded for
 * reads as "not recorded", which closes a note and never opens one.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(full);
    return entry.name.endsWith(".ts") && !/\.(test|d)\.ts$/.test(entry.name) ? [full] : [];
  });
}

/** The code of every source file, its comments left out, by its path from `src/`. */
const code = new Map(sources(src).map((file) => [
  path.relative(src, file).split(path.sep).join("/"),
  fs.readFileSync(file, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1"),
]));

/** A call of the name, not its declaration and not a method of that name. */
const calls = (text: string, name: string): boolean => new RegExp(`(?<![\\w.])(?<!function )${name}\\(`).test(text);

describe("the paths that give out a chat's words, or feed a chat", () => {
  it("are each listed with how the marks hold there", () => {
    const found = Object.fromEntries([...code].flatMap(([file, text]) => {
      // The registry and the queue are what every other file calls.
      if (file === "sessions/registry.ts" || file === "sessions/queue-item-registry.ts" || file === "sessions/held/member-chats.ts") return [];
      const used = CHAT_CALLS.filter((name) => calls(text, name)).sort();
      return used.length > 0 ? [[file, used]] : [];
    }));
    const listed = Object.fromEntries(Object.entries(CHAT_PATHS).map(([file, entry]) => [file, [...entry.calls].sort()]));
    // A new one here: ask the notes (and the boards) before it gives anything out, or hand the marks on; then list it.
    expect(found).toEqual(listed);
  });
});

describe("the board question", () => {
  it("is asked only where each use has been looked at", () => {
    const found = Object.fromEntries([...code].flatMap(([file, text]) => {
      if (!/privacy\/|"\.\/(readable|detect|marks)\.js"|\bVisibility\b/.test(text)) return [];
      const uses = text.match(BOARD_QUESTIONS)?.length ?? 0;
      return uses > 0 ? [[file, uses]] : [];
    }));
    const listed = Object.fromEntries(Object.entries(BOARD_QUESTION_USES).map(([file, entry]) => [file, entry.uses]));
    // A new use here asks only whether a board is private. If what it hides is a chat, or words a chat wrote, it wants
    // `anyMarked`, `hiddenNotes` or `notesCarried`; if it is about a Todo or a board, count it in with why.
    expect(found).toEqual(listed);
  });
});

/** The same code without its imports, so that a name in one is not taken for a call. */
const unimported: Array<[file: string, code: string]> = [...code]
  .filter(([file]) => !file.includes("test-support"))
  .map(([file, text]) => [file, text.replace(/^(import|export)\s[^;]*?from\s[^;]*;/gm, "")] as [string, string])
  .sort(([a], [b]) => a.localeCompare(b));

/** The text between a call's parentheses, `rest` starting at the opening one. */
function argumentsOf(rest: string): string {
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")" && --depth === 0) return rest.slice(1, i);
  }
  return rest;
}

/** Each call of one of `names`: the file, the name, and what it is given. A declaration is not a call. */
function callsOf(names: readonly string[]): Array<{ file: string; name: string; given: string }> {
  const pattern = new RegExp(`\\b(${names.join("|")})\\s*\\(`, "g");
  return unimported.flatMap(([file, code]) => [...code.matchAll(pattern)].flatMap((match) => {
    const before = code.slice(Math.max(0, match.index - 24), match.index);
    // `route(` is the session manager's only when something is asked of it.
    if (/function\s+$/.test(before) || (match[1] === "route" && !/(manager|sessionManager)\.$/i.test(before))) return [];
    const given = argumentsOf(code.slice(match.index + match[0].length - 1));
    // A method's own declaration names its parameters' types.
    return /^\s*\w+\??:\s/.test(given) ? [] : [{ file, name: match[1]!, given }];
  }));
}

const tally = <T,>(items: readonly T[], key: (item: T) => string): Record<string, number> =>
  items.reduce<Record<string, number>>((found, item) => ({ ...found, [key(item)]: (found[key(item)] ?? 0) + 1 }), {});

const expected = (list: Record<string, [number, string]>): Record<string, number> =>
  Object.fromEntries(Object.entries(list).map(([key, [count]]) => [key, count]));

describe("who is behind a chat", () => {
  it("is said by every call that starts, feeds or copies one, or the call is listed with why it need not", () => {
    const unnamed = callsOf(BEHIND_CALLS).filter(({ given }) => !/noteBehind/i.test(given));
    expect(tally(unnamed, ({ file, name }) => `${file} ${name}`)).toEqual(expected(BEHIND_UNNAMED));
  });

  it("is a known one, where it writes a message, a card or a queued turn", () => {
    expect(tally(callsOf(["insertMessage", "enqueueQueueItem", "applyBlockEnvelope"]).filter(({ file }) => file !== "sessions/registry.ts" && file !== "sessions/queue-item-registry.ts"), ({ file }) => file))
      .toEqual(expected(BEHIND_WORDS));
  });

  it("is a known one, where the people of a chat are written", () => {
    const writers = ["startPeople", "addPeople", "inheritPeople", "recordWriters", "recordCopy", "startNotePeople", "addNotePeople"];
    const calls = callsOf(writers).filter(({ file }) => file !== "notes/human/chat-people.ts");
    expect(tally(calls, ({ file }) => file)).toEqual(BEHIND_WRITERS);
  });

  it("copies a chat only where the copy's people are written with it", () => {
    const copiers = callsOf(["duplicateSession"]).map(({ file }) => file);
    expect(copiers).toEqual(["gateway/api.ts"]);
    expect(unimported.find(([file]) => file === "gateway/api.ts")![1]).toMatch(/duplicateSession\([\s\S]{0,400}recordCopy\(/);
  });

  it("writes the two tables in the one module that owns them", () => {
    const writing = unimported.filter(([, code]) => /\b(INSERT(?: OR \w+)? INTO|REPLACE INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+session(_note)?_people\b/i.test(code));
    expect(writing.map(([file]) => file)).toEqual(["calendar/privacy/session-people.ts"]);
  });
});
