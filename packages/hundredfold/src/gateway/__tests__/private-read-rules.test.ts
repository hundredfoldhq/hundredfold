import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REFUSED_ROUTES, SCOPED_ROUTES } from "../department-scope/rules.js";
import { READ_RULES } from "../private-read-rules.js";

/**
 * The read inventory (FR-073): every route literal the gateway and the calendar serve has a reader rule, and so has
 * every route the department-scope table lists. Adding a route without one fails here.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "private-read-rules.ts" ? [full] : [];
  });
}

/** The registry's lists and searches of sessions, and the one built on them. */
const LISTS_SESSIONS = /\b(?:listSessions|searchSessions|searchSessionsFiltered|searchMessages|listPinnedSessions|listRecentPerGroup|listSessionsForGroup|listChildSessions|listSessionsByWorkItem|listSessionsByIdPrefix|listSessionsCreatedSince|getSessionGroupCounts|listStartedSessions\w*)\(/;
const ASKS_WHO_MAY_READ = /from "[./]+\/calendar\/privacy\/(?:session-access|run-sessions)\.js"/;

/** Modules that list sessions and ask nobody who is reading, each with why nothing it lists is handed to a caller. */
const NOT_HANDED_OUT: Readonly<Record<string, string>> = {
  "accounts/member-routes.ts": "a member's own sign-ins, which are not chat sessions",
  "accounts/member-todo-work.ts": "the sessions on a Todo, kept only where ownChatOf lets that member open them as a chat",
  "accounts/member-writes.ts": "asks only whether anything runs on a Todo, and tells the member nothing of any session",
  "gateway/board-walk-api.ts": "its replies are pruned (private-read-filter.ts)",
  "gateway/delegation-fresh-session.ts": "the caller's own children, to pick one to hand a Todo to",
  "gateway/delegation-retry.ts": "the sessions on a Todo a keyed delegation itself made, to tell whether its start is still owed; only a held retry is told an id, that of a session on its person's personal board",
  "gateway/server.ts": "ids, to sweep files left by sessions that are gone",
  "gateway/session-fallback-cascade.ts": "the sessions below one the caller may change; a scheduler run has no parent",
  "gateway/status-reconciler.ts": "to settle sessions left running",
  "gateway/todo-dispatch.ts": "the sessions on a Todo, to decide whether it may start",
  "gateway/work-item-authority.ts": "the sessions on a Todo, to decide who may change it",
  "gateway/work-item-owner.ts": "the sessions on a Todo, to find its owner",
  "gateway/work-item-status-lane.ts": "the sessions on a Todo, to find its producer",
  "search/global-search.ts": "entity-results.ts, which asks",
};

const literals = new Set(["gateway", "calendar", "memory"].flatMap((dir) => sourceFiles(path.join(src, dir))).flatMap((file) =>
  [...fs.readFileSync(file, "utf-8").matchAll(/["'`](\/api\/[A-Za-z0-9_/:.*-]*)/g)].map((match) => match[1])));

describe("the private-board read inventory", () => {
  it("has a rule for every route the source serves", () => {
    expect(literals.size).toBeGreaterThan(100);
    expect([...literals].filter((literal) => !READ_RULES[literal])).toEqual([]);
  });

  it("has a rule for every route of the department-scope table", () => {
    const listed = [...SCOPED_ROUTES.map((row) => row.route), ...Object.keys(REFUSED_ROUTES)];
    expect(listed.filter((route) => !READ_RULES[route])).toEqual([]);
  });

  it("names no route the source does not serve", () => {
    const listed = new Set([...SCOPED_ROUTES.map((row) => row.route), ...Object.keys(REFUSED_ROUTES)]);
    expect(Object.keys(READ_RULES).filter((route) => !literals.has(route) && !listed.has(route))).toEqual([]);
  });

  it("calls no route write-only that the scoped table reads", () => {
    const read = SCOPED_ROUTES.filter((row) => (row.method === "GET" || row.method === "*") && READ_RULES[row.route] === "write-only");
    expect(read.map((row) => row.route)).toEqual([]);
  });

  it("has an answer for who may read in every module that lists sessions", () => {
    const listing = ["gateway", "search", "accounts", "mcp"].flatMap((dir) => sourceFiles(path.join(src, dir)))
      .map((file) => ({ name: path.relative(src, file).split(path.sep).join("/"), text: fs.readFileSync(file, "utf-8") }))
      .filter(({ text }) => LISTS_SESSIONS.test(text));
    expect(listing.length).toBeGreaterThan(15);
    const unanswered = listing.filter(({ text }) => !ASKS_WHO_MAY_READ.test(text)).map(({ name }) => name);
    expect(unanswered.sort()).toEqual(Object.keys(NOT_HANDED_OUT).sort());
  });
});
