import type { Database as DatabaseType } from "better-sqlite3";
import { READ_RULES } from "../../gateway/private-read-rules.js";
import { HELD_ROUTES } from "../../gateway/held-router.js";
import { MEMBER_ROUTES } from "../member-routes.js";
import { day, type Secret } from "./project-sweep-world.js";
import { TODO_DISPATCHER_NAME } from "../../gateway/system-employees.js";

/**
 * Every route the gateway serves, as the project privacy sweep asks for it. The list is the gateway's own tables: the
 * private-board read inventory, which has every route literal in the source (private-read-rules.test.ts holds it to
 * that), and the member and held-agent tables. A route added later is asked for too. One with a parameter nobody here
 * can fill fails the sweep until it is listed.
 */

const bare = (route: string): string => route.replace(/\*$/, "").replace(/\/$/, "");

export function sweptRoutes(): string[] {
  const all = [
    ...Object.keys(READ_RULES),
    ...MEMBER_ROUTES.map((route) => route.pattern),
    ...HELD_ROUTES.map((route) => route.pattern),
  ];
  return [...new Set(all.map(bare))].filter((route) => route !== "/api" && route !== "").sort();
}

/** The routes that serve a read, by the same tables: everything the inventory does not mark write-only, and the two GET tables. */
export function readRoutes(): string[] {
  const listed = Object.entries(READ_RULES).filter(([route, rule]) => rule !== "write-only" && bare(route) === route).map(([route]) => route);
  const tabled = [...MEMBER_ROUTES, ...HELD_ROUTES].filter((route) => route.method === "GET").map((route) => route.pattern);
  return [...new Set([...listed, ...tabled])].sort();
}

/** The ids a route's parameters may stand for, read from the database as it is now. */
export interface Ids {
  todos: string[];
  sessions: string[];
  /** A real message of each chat, its first: what a search hit would hand to the routes that read around one. */
  messageOf: (sessionId: string) => string;
  projects: string[];
  departments: string[];
  comments: string[];
  decisions: string[];
  runs: string[];
  series: string[];
  changes: string[];
  blocks: string[];
  hookRuns: string[];
  sprints: string[];
  accounts: string[];
  memories: string[];
}

/**
 * A gate holds or fails by route, so each route is asked with a few of each kind of id: the Todos the project was used on,
 * the chats on them, and one or two of everything else.
 */
export function idsNow(db: DatabaseType, used: readonly string[]): Ids {
  const all = (sql: string, ...values: unknown[]) => db.prepare(sql).pluck().all(...values) as string[];
  const newest = (table: string, count = 2, column = "id") => all(`SELECT ${column} FROM ${table} ORDER BY rowid DESC LIMIT ${count}`);
  const todos = JSON.stringify(used);
  return {
    todos: [...used],
    sessions: [...new Set([
      ...all("SELECT id FROM sessions WHERE work_item_id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 4", todos),
      // A chat given a brief keeps it after its Todo has moved on and the link is gone.
      ...all("SELECT id FROM sessions WHERE employee = ? ORDER BY rowid DESC LIMIT 6", TODO_DISPATCHER_NAME),
      ...all("SELECT id FROM sessions WHERE source = 'hook' ORDER BY rowid DESC LIMIT 1"),
      ...all("SELECT id FROM sessions WHERE employee = 'mallorys-planner' ORDER BY rowid DESC LIMIT 2"),
      ...all("SELECT id FROM sessions ORDER BY rowid LIMIT 1"),
    ])],
    messageOf: (sessionId) => all("SELECT id FROM messages WHERE session_id = ? ORDER BY rowid LIMIT 1", sessionId)[0] ?? "m1",
    projects: all("SELECT id FROM projects ORDER BY rowid"),
    departments: all(`SELECT slug FROM departments WHERE slug IN (SELECT department FROM projects) OR slug IN ('ops', 'lab') ORDER BY rowid`),
    comments: all("SELECT id FROM work_item_comments WHERE work_item_id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 2", todos),
    decisions: newest("decisions"),
    // One of each calendar's: a run is read by its own owner.
    runs: all("SELECT id FROM calendar_runs GROUP BY owner"),
    series: newest("calendar_series"),
    changes: newest("calendar_changes", 3),
    blocks: newest("calendar_work_blocks"),
    hookRuns: newest("board_hook_runs", 4),
    sprints: newest("sprints", 1),
    accounts: all("SELECT id FROM users WHERE instance_role = 'owner' ORDER BY rowid"),
    memories: newest("memory_entries", 8),
  };
}

type Fill = Partial<Record<string, (ids: Ids) => string[]>>;
const fixed = (...values: string[]) => () => values;

/** By route: the first rule that matches and names the parameter fills it. */
const FILLS: ReadonlyArray<readonly [RegExp, Fill]> = [
  [/\/(work-items|todos)\/:id/, { id: (ids) => ids.todos, cid: (ids) => ids.comments, aid: fixed("att_000000000000"), sessionId: (ids) => ids.sessions }],
  [/\/memory\/entries\/:id/, { id: (ids) => ids.memories }],
  [/\/(sessions|chats)\/:id/, {
    id: (ids) => ids.sessions, itemId: fixed("1"), mode: fixed("list"), agentId: fixed("a1"), toolId: fixed("t1"),
    fileId: fixed("f1"), aid: fixed("att_000000000000"), cid: (ids) => ids.comments, messageId: fixed("m1"),
  }],
  [/\/projects\/:id/, { id: (ids) => [...ids.projects, "prj_000000000000"] }],
  [/\/departments\/:slug/, { slug: (ids) => ids.departments }],
  [/\/boards\/:department/, { department: (ids) => ids.departments, employee: fixed("insider"), userId: fixed("usr_000000000000"), inviteId: fixed("inv_000000000000"), id: fixed("x") }],
  [/\/decisions\/:id/, { id: (ids) => ids.decisions }],
  [/\/calendar\/runs\/:id/, { id: (ids) => ids.runs }],
  [/\/calendar\/series\/:id/, { id: (ids) => ids.series }],
  [/\/calendar\/changes\/:id/, { id: (ids) => ids.changes }],
  [/\/calendar\/blocks\/:id/, { id: (ids) => ids.blocks }],
  [/\/calendar\//, { id: fixed("x"), date: () => [day(2)], todoId: (ids) => ids.todos, calendarId: fixed("c"), eventId: fixed("e") }],
  [/\/hooks\/runs\/:id/, { id: (ids) => ids.hookRuns }],
  [/\/engine-limits\/dated-resets\/:id/, { id: fixed("x") }],
  [/\/hooks\/:name/, { name: fixed("record") }],
  [/\/(org\/employees|personal-employees|member\/employees)\//, { name: fixed("alice", "insider", "mallorys-planner"), id: fixed("x") }],
  [/\/sprints\/:id/, { id: (ids) => ids.sprints.length > 0 ? ids.sprints : ["spr_000000000000"], action: fixed("start") }],
  [/\/(apps|cron|files|skills|heartbeats|connectors|instances|pins|scheduled-messages|callback-deliveries|labels|sessions|people|invites|tokens)/, {
    id: fixed("x"), name: fixed("x"), key: fixed("x"), fn: fixed("x"), callId: fixed("x"),
  }],
  [/\/work-grants\//, { host: fixed("local"), id: fixed("0000000000000000") }],
  [/\/member\//, { id: fixed("x") }],
];

function valuesFor(route: string, param: string, ids: Ids): string[] {
  for (const [pattern, fill] of FILLS) {
    const values = pattern.test(route) ? fill[param] : undefined;
    if (values) return values(ids);
  }
  throw new Error(`The sweep cannot fill :${param} of ${route}: add it to FILLS in project-sweep-surfaces.ts`);
}

/** Each path a route stands for: every value of its first parameter, with the first of each of the others, and the reverse. */
export function pathsOf(route: string, ids: Ids): string[] {
  const params = [...route.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1]!);
  if (params.length === 0) return [route];
  const values = params.map((param) => valuesFor(route, param, ids));
  const paths = new Set<string>();
  values.forEach((list, varied) => {
    for (const value of list) {
      let path = route;
      params.forEach((param, index) => {
        path = path.replace(`:${param}`, encodeURIComponent(index === varied ? value : values[index]![0] ?? "x"));
      });
      paths.add(path);
    }
  });
  return [...paths];
}

const range = () => `from=${day(-2)}&to=${day(20)}`;

/** A word of the project's name and one of its description, which a search would find it by. */
export const wordsOf = (secret: Secret): [string, string] => [secret.name, secret.description].map((text) => text.split(" ")[0]!.toLowerCase()) as [string, string];

/**
 * The query strings a route is asked with besides none: the ones that narrow it to the private board, its project or words of
 * it, and the ids or message it cannot be asked without.
 */
export function queriesFor(route: string, secret: Secret, ids: Ids, url: string): string[] {
  const board = secret.ref.split(":")[0]!;
  const [named, described] = wordsOf(secret);
  const searched = [`q=${named}`, `q=${described}`];
  const todos = `ids=${ids.todos.slice(-100).join(",")}`;
  const chat = decodeURIComponent(url.split("/")[3] ?? "");
  const todoList = [
    "sprint=all", `sprint=all&department=${board}`, `sprint=all&rootDepartment=${board}`, `sprint=all&is.project=${secret.ref}`,
    `sprint=all&not.project=${board}:-`, `sprint=all&department=${secret.ref}`, "sprint=all&rootDepartment=ops", `sprint=all&text=${named}`, `sprint=all&q=${named}`,
  ];
  const table: Record<string, string[]> = {
    "/api/work-items": todoList,
    "/api/search/work-items": todoList,
    "/api/work-items/trees": [todos],
    "/api/member/boards/:department/todos": [`is.project=${secret.ref}`, "sprint=all"],
    "/api/search/global": [...searched, `q=${board}`],
    "/api/search": [...searched, `q=${board}`],
    "/api/search/sessions": [`text=${named}`, `text=${described}`, "employee=insider"],
    "/api/calendar/operator-account/closing": ids.accounts.map((id) => `accountId=${id}`),
    "/api/search/messages": [...searched, "q=Project"],
    "/api/knowledge/search": searched,
    "/api/knowledge/file": [`path=knowledge/departments/${board}/state.md`],
    "/api/projects": ["includeArchived=true", `department=${board}&includeArchived=true`],
    "/api/departments": ["includeArchived=true"],
    "/api/member/projects": ["includeArchived=true", `department=${board}`],
    "/api/calendar": [range()],
    "/api/calendar/changes": [range()],
    "/api/calendar/planned": [todos],
    "/api/calendar/series": [`board=${board}`, `board=${secret.ref}`],
    "/api/calendar/runs": ["limit=50"],
    "/api/memory/entries": [`project=${secret.ref}`, ...searched],
    "/api/member/memory/entries": [`project=${secret.ref}`, ...searched],
    "/api/memory/review": ["limit=200", `store=${board}`],
    "/api/member/memory/review": ["limit=200", `store=${board}`],
    "/api/hooks/runs": ["limit=200"],
    "/api/sessions": ["limit=200", "scope=recent&limit=200"],
    "/api/sessions/:id/messages": ["limit=200"],
    "/api/sessions/:id/context": [`message=${ids.messageOf(chat)}&radius=10`],
  };
  return ["", ...(table[route] ?? []).map((query) => `?${query}`)];
}

/**
 * Routes no write is sent to, each with why: a write with an empty body would still act on the instance or the reader's
 * own sign-in, and none of them takes a Todo, a project or a board's name. Every other route is sent POST, PATCH and PUT.
 */
export const NOT_WRITTEN_TO: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/api\/auth(\/|$)/, "signs the reader in or out"],
  [/^\/api\/member\/(password|sessions)/, "the member's own sign-in"],
  [/^\/api\/system\/restart$/, "restarts the gateway"],
  [/^\/api\/instances/, "creates or starts another instance"],
  [/^\/api\/(engines|engine-limits)/, "starts engine programs"],
  [/^\/api\/(voice|tts|terminals)/, "downloads models or opens a terminal"],
  [/^\/api\/(board-walk|connectors|onboarding|config|skills)/, "company configuration"],
  [/^\/api\/calendar\/google/, "talks to Google"],
];

export const WRITES = ["POST", "PATCH", "PUT"] as const;
/** Deletes are sent only where the id is a Todo's, a comment's or a calendar entry's. */
export const DELETABLE = /^\/api\/(member\/todos|work-items|calendar\/(series|blocks|busy))\/.*:/;

/** The bodies that name a place, on the routes that take one. `ref` is what is asked for. */
export const REF_WRITES: ReadonlyArray<{ method: string; route: string; body: (ref: string) => Record<string, unknown> }> = [
  { method: "POST", route: "/api/work-items", body: (ref) => ({ title: "probe", department: ref }) },
  { method: "PATCH", route: "/api/work-items/:id", body: (ref) => ({ department: ref, expectedVersion: 1 }) },
  { method: "POST", route: "/api/work-items/:id/department", body: (ref) => ({ department: ref }) },
  { method: "POST", route: "/api/member/boards/:department/todos", body: (ref) => ({ title: "probe", department: ref }) },
  { method: "PUT", route: "/api/member/todos/:id/project", body: (ref) => ({ project: ref }) },
  { method: "POST", route: "/api/calendar/series", body: (ref) => ({ template: { title: "probe" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: day(3), board: ref }) },
];
