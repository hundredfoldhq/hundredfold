import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BOARD_QUESTION_USES, BOARD_QUESTIONS, CHAT_CALLS, CHAT_PATHS } from "./chat-words-paths.js";

/**
 * A note marks chats on an instance with no private board, where every check of the board question does nothing. No call can
 * return "nobody forgot to ask", so the source is read (specs/025-notes-canvas, P8).
 *
 * What this cannot see: another call in a file already listed for it; a chat's words or title read with SQL, handed in as an
 * argument, or carried by a live frame under another key than `sessionId`; a call through another name; and whether what a
 * line of the list says is true, which the behaviour tests hold for the places they drive.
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
