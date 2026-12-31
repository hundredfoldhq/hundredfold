import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * specs/025-notes-canvas, T012: a new place that starts, feeds or copies a chat fails here until it says who is behind it
 * (plan.md P7, `session_note_people`). The types already hold the writers of `session_people` to it: a call that names its
 * people there without naming them for notes does not compile. This reads the source for what the types let through: a call
 * that names nobody at all, a message or a queued turn written by a new hand, and a row written past the two modules.
 *
 * It cannot see: a call through another name, or a function that is new and not listed below; arguments built somewhere else
 * and handed on in a variable (each such call is listed, and the object it hands on is checked by nobody); whether the people
 * a call names are the right ones; a second writer of words in a file already listed for one, where one call replaces another;
 * words given to a running engine directly, past the queue (steering, typing into a terminal); and anything written outside
 * this package. A chat nobody was recorded for reads as "not recorded", which closes a note and never opens one.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The calls that start a chat, put somebody else's words into one, or copy one. Each names `noteBehind`, or is listed. */
const NAMING_CALLS = [
  "createSession", "claimSessionDelivery", "claimSessionDeliveryWithinSourceLimit", "spawnSession", "startTodoDispatcher",
  "startPuttingInProgress", "wakeEmployeeOnTodo", "wakeRootOnTodo", "deliverIntoSession", "deliverIntoSessionOutcome",
  "runCronJob", "route",
];

const CHAT_SOURCE = "the source is a chat, whose people go with the delivery (noteBehindOfDelivery)";
const HANDED = "hands on the input it was given, which names them";

/** Calls that do not say `noteBehind`, as `file function`, and why that is right. */
const UNNAMED: Record<string, [count: number, why: string]> = {
  "apps/host/context-gateway.ts spawnSession": [1, "hands an app's input on; both of the host's callers name nobody it can (unrecorded)"],
  "calendar/runs/session.ts spawnSession": [1, "spawnInput, in the same file, names the owner"],
  "engines/opencode-server-turn.ts createSession": [2, "the engine's own thread, not a chat of ours"],
  "engines/opencode-v2-turn.ts createSession": [2, "the engine's own thread, not a chat of ours"],
  "gateway/connector-route.ts route": [1, "its options, above, name the operator"],
  "gateway/remote-mcp/principal.ts createSession": [1, "an empty chat: the list is started on the next line"],
  "gateway/spawn-session.ts createSession": [1, "spawnPeople, above it, names both lists"],
  "gateway/member-start.ts startTodoDispatcher": [1, HANDED],
  "gateway/todo-comment-routing.ts deliverIntoSessionOutcome": [1, "the input made in wakeTarget names them"],
  "gateway/todo-comment-routing.ts wakeEmployeeOnTodo": [1, "the input made in wakeTarget names them"],
  "gateway/todo-comment-routing.ts wakeRootOnTodo": [1, "the input made in wakeTarget names them"],
  "gateway/todo-dispatch.ts wakeEmployeeOnTodo": [1, "personalWake carries the start's own"],
  "gateway/todo-employee-session.ts claimSessionDelivery": [1, "the identity above it names them"],
  "gateway/todo-employee-session.ts claimSessionDeliveryWithinSourceLimit": [1, "the identity above it names them"],
  "gateway/todo-employee-session.ts deliverIntoSessionOutcome": [2, HANDED],
  "decisions/service.ts wakeEmployeeOnTodo": [1, "the input above it names them"],
  "decisions/service.ts wakeRootOnTodo": [1, "the input above it names them"],
  "sessions/callbacks.ts claimSessionDelivery": [4, CHAT_SOURCE],
  "sessions/lost-background-tasks.ts claimSessionDelivery": [1, CHAT_SOURCE],
  "sessions/registry.ts claimSessionDelivery": [1, HANDED],
  "sessions/restart-resume.ts claimSessionDelivery": [2, CHAT_SOURCE],
  "gateway/self-compaction-api.ts claimSessionDelivery": [2, CHAT_SOURCE],
  "gateway/stopped-sends.ts claimSessionDelivery": [1, CHAT_SOURCE],
  "gateway/lateral-send-watch.ts claimSessionDelivery": [1, CHAT_SOURCE],
};

/** Every file that writes a message or a queued turn into a chat, how often, and where its people are recorded. */
const WORDS_WRITTEN: Record<string, [calls: number, why: string]> = {
  "accounts/member-chat-live.ts": [1, "the chat's own half-written reply, kept when it is cut off"],
  "gateway/api.ts": [4, "a delegation's brief (named as the chat is made), a sent message (recordWriters), an old transcript copied in for display"],
  "gateway/external-turns.ts": [2, "the engine's own turns in its own terminal"],
  "gateway/files.ts": [1, "a file pushed into a chat: session-file-read.ts records the pusher first"],
  "gateway/member-chats.ts": [1, "a member's message: the claim beside it records them"],
  "gateway/spawn-session.ts": [2, "the first message of a chat made with its people"],
  "gateway/todo-dispatch.ts": [2, "a Dispatcher's brief, into a chat made with its people"],
  "gateway/todo-employee-session.ts": [2, "a first turn, into a chat made with its people"],
  "gateway/web-turn-surface.ts": [1, "the gateway's own notice in the chat"],
  "sessions/held/failure.ts": [1, "the gateway's own notice in the chat"],
  "sessions/incoming-turn.ts": [1, "a turn's own row: whoever sent it was recorded where it was sent"],
  "sessions/login-stops.ts": [1, "the chat's own stopped turn, queued again"],
  "sessions/manager.ts": [1, "a connector's message: recorded as the chat is made or written"],
  "sessions/switch-notice.ts": [1, "the gateway's own notice in the chat"],
  "sessions/turn/engine-run.ts": [1, "the chat's own reply"],
  "sessions/turn/rate-limit-turn.ts": [1, "the chat's own reply"],
  "sessions/turn/settle.ts": [1, "the chat's own reply"],
  "voice/deliver.ts": [1, "the speaker's words: recordWriters, above it"],
};

/** The writers of the two lists take the people as an argument they must be given. Where each is called from. */
const PEOPLE_WRITTEN: Record<string, number> = {
  "calendar/privacy/people-writes.ts": 3,
  "calendar/privacy/session-people.ts": 4,
  "gateway/api.ts": 2,
  "gateway/pty-ws.ts": 1,
  "gateway/queue-routes.ts": 1,
  "gateway/remote-mcp/principal.ts": 1,
  "gateway/scheduled-messages-api.ts": 1,
  "gateway/session-file-read.ts": 1,
  "sessions/manager.ts": 1,
  "sessions/registry.ts": 3,
  "voice/deliver.ts": 1,
};

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");

const sources: Array<[file: string, code: string]> = fs.readdirSync(SRC, { recursive: true })
  .map((file) => String(file).split(path.sep).join("/"))
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.includes("__tests__") && !file.includes("test-support"))
  .sort()
  .map((file) => [file, withoutComments(fs.readFileSync(path.join(SRC, file), "utf-8")).replace(/^(import|export)\s[^;]*?from\s[^;]*;/gm, "")]);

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
  return sources.flatMap(([file, code]) => [...code.matchAll(pattern)].flatMap((match) => {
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

describe("every place that starts, feeds or copies a chat", () => {
  it("says who is behind it, or is listed with why it need not", () => {
    const unnamed = callsOf(NAMING_CALLS).filter(({ given }) => !/noteBehind/i.test(given));
    expect(tally(unnamed, ({ file, name }) => `${file} ${name}`)).toEqual(expected(UNNAMED));
  });

  it("is a known one, where it writes a message or a queued turn", () => {
    expect(tally(callsOf(["insertMessage", "enqueueQueueItem"]).filter(({ file }) => file !== "sessions/registry.ts" && file !== "sessions/queue-item-registry.ts"), ({ file }) => file))
      .toEqual(expected(WORDS_WRITTEN));
  });

  it("is a known one, where the people of a chat are written", () => {
    const writers = ["startPeople", "addPeople", "inheritPeople", "recordWriters", "recordCopy", "startNotePeople", "addNotePeople"];
    const calls = callsOf(writers).filter(({ file }) => file !== "notes/human/chat-people.ts");
    expect(tally(calls, ({ file }) => file)).toEqual(PEOPLE_WRITTEN);
  });

  it("copies a chat only where the copy's people are written with it", () => {
    const copiers = callsOf(["duplicateSession"]).map(({ file }) => file);
    expect(copiers).toEqual(["gateway/api.ts"]);
    expect(sources.find(([file]) => file === "gateway/api.ts")![1]).toMatch(/duplicateSession\([\s\S]{0,400}recordCopy\(/);
  });

  it("writes the two tables in the one module that owns them", () => {
    const writing = sources.filter(([, code]) => /\b(INSERT(?: OR \w+)? INTO|REPLACE INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+session(_note)?_people\b/i.test(code));
    expect(writing.map(([file]) => file)).toEqual(["calendar/privacy/session-people.ts"]);
  });
});
