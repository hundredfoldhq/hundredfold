import path from "node:path";
import { canonical, ID_IS_A_REFERENCE } from "./access-routes.js";
import { FIND, home, MARKED, NOTES, WORDS, type Reader, type Reply, type World } from "./access-planted.js";

/** How one path is asked, as one reader, and what in the answer they should not have been given (T070). */

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface Question {
  route: string;
  method: Method;
  url: string;
  body?: unknown;
  /** The same question about a chat, and whatever else is named, that does not exist. Undefined where nothing is named. */
  missing?: { url: string; body?: unknown };
}

const SECRETS = Object.values(WORDS) as string[];

/** A stored file's path as the instance's own reader of it takes one. */
const managed = (stored: string): string => path.relative(home, stored);

/** A made-up id of the same shape as a real one. */
function absent(id: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(id)) return "00000000-0000-4000-8000-000000000000";
  return /^[A-Z]{3}-\d+$/.test(id) ? `${id.slice(0, 3)}-999` : id.replace(/[0-9a-f]{6,}/g, (hex) => "0".repeat(hex.length)).replace(/_1$/, "_0");
}

/**
 * Every id and address a request can name that belongs to the note or to a chat that holds its words, each with its made-up
 * twin, longest first so that none cuts another. A Todo, a cron job, a person or a record of work is no chat: asking about
 * one is not asking about a chat that does not exist.
 */
function twins(world: World): Array<[real: string, fake: string]> {
  const { filePath, givenPath, file, givenFile, note, heartbeat, scheduled, decision, queueItem, message } = world.ids;
  const all: Array<[string, string]> = [...Object.values(world.marked), note, file, givenFile, heartbeat, scheduled, decision, queueItem, message]
    .map((id) => [id, absent(id)]);
  // A file that is not there, and in no chat's folder, whose name would hold an id that is swapped in its turn.
  const nowhere = path.join(path.parse(filePath).root, "nowhere", "nothing.txt");
  all.push([filePath, nowhere], [encodeURIComponent(filePath), encodeURIComponent(nowhere)], [givenPath, nowhere]);
  for (const real of [filePath, givenPath]) all.push([managed(real), "uploads/absent/none.txt"]);
  all.push([world.marked.read.slice(0, 8), "00000000"]);
  return all.sort(([a], [b]) => b.length - a.length);
}

/**
 * The routes asked about every chat that holds the words, by every reader: one that was not handed the mark is found here,
 * and on the lists. The long run asks every route about every chat.
 */
const EVERY_CHAT: ReadonlySet<string> = new Set(["/api/sessions/:", "/api/sessions/:/messages", "/api/sessions/:/children"]);

const LISTS_OTHERS: ReadonlySet<string> = new Set([
  "/api/sessions/:/children", "/api/sessions/:/waits", "/api/sessions/:/scheduled-messages", "/api/sessions/:/inspector",
]);

/** What stands in each `:` of a route. The first may be many: every chat that holds the words, where all are asked. */
function fillers(world: World, route: string, everyChat: boolean, reading = false): string[] {
  const { ids, marked } = world;
  // These list something of another chat, so they are also read of the chats that only show one that holds the words.
  const chats = [...(everyChat ? Object.values(marked) : [marked.read]), ...(reading && LISTS_OTHERS.has(route) ? world.through : [])];
  const parts = route.split("/");
  let filled = [""];
  for (let at = 1; at < parts.length; at++) {
    const part = parts[at]!;
    const before = parts[at - 1]!;
    const values = part === "*" ? ["x1"] : part !== ":" ? [part]
      : before === "sessions" ? (at === 3 ? chats : [marked.read])
      : before === "chats" ? [marked.memberChat, marked.sharedMemberChat]
      : before === "work-items" ? [ids.todo, ids.delegationTodo, ...(reading ? [ids.belowTodo] : [])]
      // What is taken on is a Todo or a job that is there, so that whoever is refused is refused something.
      : before === "instruction-authors" ? ["todo", "cron"]
      : route.startsWith("/api/instruction-authors/") ? (before === "todo" ? [ids.todo] : [ids.todo, ids.cron])
      : before === "files" && route.startsWith("/api/sessions/") ? ["read", "raw", "probe"]
      : before === "files" && route.startsWith("/api/human-notes/") ? [ids.noteFile]
      : before === "human-notes" ? [ids.note]
      // Only read here: a restore of it would change the world, and is asked of a version that is not there.
      : before === "versions" && route === "/api/human-notes/:/versions/:" ? ["ver_1"]
      // The one a chat attached, and the one it was given.
      : before === "files" ? [ids.file, ids.givenFile]
      : before === "runs" && route.startsWith("/api/calendar/") ? ["run_1", "run_3"]
      : [({
        queue: ids.queueItem, subagents: "agent-1", "tool-details": "tool_1", "employee-chats": marked.memberChat, people: ids.member,
        decisions: ids.decision, heartbeats: ids.heartbeat, "scheduled-messages": ids.scheduled, cron: ids.cron,
        "callback-deliveries": ids.delivery, runs: ids.hookRun, pty: marked.read, voice: marked.read,
      } as Record<string, string>)[before] ?? "x1"];
    filled = filled.flatMap((start) => values.map((value) => `${start}/${value}`));
  }
  return filled;
}

/** Asked besides the bare path, where a list or a search takes what it is asked about from the query. */
const EXTRA_QUERIES: Readonly<Record<string, readonly string[]>> = {
  "/api/work-items/:/sessions": ["tree=1"],
  "/api/sessions": ["pinned=1", "parentSessionId={chat}", "idPrefix={prefix}", "workItemId={todo}", "view=grouped", "employee=alice&limit=200"],
  "/api/search/sessions": [`text=${FIND}`, "needsAttention=true", "parentSessionId={chat}"],
  "/api/search/messages": [`query=${FIND}&sessionId={chat}`],
  "/api/human-notes": [`q=${FIND}`],
  "/api/search/global": [`q=${FIND}`],
  // Without the days asked for it is refused.
  "/api/calendar": ["from={yesterday}&to={later}"],
  "/api/files/read": ["path={file}", "path={given}"],
  "/api/files/probe": ["path={file}", "path={given}"],
};

function withMissing(world: World, question: Question): Question {
  const swap = (text: string): string => twins(world).reduce((out, [real, fake]) => out.split(real).join(fake), text);
  const url = swap(question.url);
  const body = question.body === undefined ? undefined : JSON.parse(swap(JSON.stringify(question.body))) as unknown;
  if (url === question.url && JSON.stringify(body) === JSON.stringify(question.body)) return question;
  return { ...question, missing: { url, ...(body === undefined ? {} : { body }) } };
}

/** Every read of one route: bare, and where nothing in the path says what is wanted, with a query that does. */
export function reads(world: World, route: string, full: boolean): Question[] {
  const { ids, marked } = world;
  // A file's path only where a route reads one: elsewhere it comes back cut short in a refusal, and no twin of it would match.
  const oneFile = route.startsWith("/api/sessions/:/files/") ? `&path=${encodeURIComponent(ids.filePath)}` : "";
  const rich = `q=${FIND}&query=${FIND}&limit=200&radius=3&sessionId=${marked.read}&message=${ids.message}${oneFile}`;
  const day = (from: number): string => new Date(Date.now() + from * 86_400_000).toISOString().slice(0, 10);
  const extras = (EXTRA_QUERIES[route] ?? []).map((query) =>
    query.replace("{chat}", marked.read).replace("{prefix}", marked.read.slice(0, 8)).replace("{todo}", ids.todo)
      .replace("{yesterday}", day(-1)).replace("{later}", day(3))
      .replace("{file}", managed(ids.filePath)).replace("{given}", managed(ids.givenPath)));
  const bare = !route.includes(":") || route.startsWith("/api/sessions/:/files/") || route === "/api/sessions/:/context" ? ["", rich] : [""];
  return fillers(world, route, full || EVERY_CHAT.has(route), true).flatMap((url) => [...bare, ...extras]
    .map((query) => withMissing(world, { route, method: "GET", url: query ? `${url}?${query}` : url })));
}

/** What a write to a chat, or one naming a chat, carries, so that it is refused for who asks and not for what it says. */
const BODIES: Readonly<Record<string, (chat: string) => unknown>> = {
  "/api/sessions": (chat) => ({ prompt: "neutral words", employee: "alice", parentSessionId: chat }),
  "/api/delegations": (chat) => ({ task: "neutral words", employee: "bob", parentSessionId: chat }),
  "/api/sessions/bulk-delete": (chat) => ({ ids: [chat] }),
  "/api/sessions/:": () => ({ title: "neutral title" }),
  "/api/sessions/:/message": () => ({ message: "neutral words" }),
  "/api/sessions/:/attachments": () => ({ content: Buffer.from("neutral").toString("base64"), filename: "neutral.txt" }),
  "/api/sessions/:/scheduled-messages": () => ({ message: "neutral words", sendAt: new Date(Date.now() + 86_400_000).toISOString() }),
  "/api/sessions/:/detach": (chat) => ({ childSessionId: chat }),
  "/api/sessions/:/reattach": (chat) => ({ childSessionId: chat }),
  "/api/sessions/:/queue/:": () => ({ prompt: "neutral words" }),
  "/api/scheduled-messages/:": () => ({ message: "neutral words" }),
  "/api/decisions/:/answer": () => ({ option: 1, surface: "needs-you" }),
  "/api/member/decisions/:/answer": () => ({ option: 1, surface: "needs-you" }),
  "/api/heartbeats": () => ({ message: "neutral words", everySeconds: 3600 }),
  "/api/pins": (chat) => ({ key: chat }),
  "/api/member/chats": () => ({ employee: "minas-helper", prompt: "neutral words" }),
  "/api/member/chats/:/message": () => ({ message: "neutral words" }),
};

export const bodyFor = (route: string, chat: string): unknown => BODIES[route]?.(chat) ?? {};

export const WRITING: readonly Method[] = ["POST", "PUT", "PATCH", "DELETE"];

/** Every write of one route: each method, as the source seldom says which ones a path takes. */
export function writes(world: World, route: string, full: boolean): Question[] {
  const body = bodyFor(route, world.marked.read);
  return fillers(world, route, full).flatMap((url) => WRITING.map((method) =>
    withMissing(world, { route, method, url, ...(method === "DELETE" && !(route in BODIES) ? {} : { body }) })));
}

/** An answer with what differs between any two requests taken out, and every id named replaced. Its status stays as it is. */
function comparable(world: World, reply: Reply): string {
  const headers = Object.entries(reply.headers)
    .filter(([name]) => !["date", "etag", "content-length", "connection", "keep-alive", "transfer-encoding", "last-modified"].includes(name))
    .sort(([a], [b]) => a.localeCompare(b));
  let out = `${JSON.stringify(headers)} ${reply.text}`;
  for (const [real, fake] of twins(world)) out = out.split(real).join("ID").split(fake).join("ID");
  // What differs between two answers to one question, and nothing else: the ids and Todo numbers of what a write has just
  // made, the time and how long the gateway has been up, and whether the engines' limits happened to be being fetched.
  // Counts and every other number are compared as they are.
  return `${reply.status} ${out}`.replace(/,"refreshing":true/g, "").replace(/"uptime":\d+/g, "UPTIME").replace(/\b[A-Z]{3}-\d+\b/g, "TODO").replace(/#\d+ - /g, "#N - ")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID").replace(/_[0-9a-f]{8,}/g, "_ID")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "TIME").replace(/\b1[6-9]\d{11}\b/g, "TIME")
    // The questions asked beside this one add their own lines to Memory's activity, for entries that are not there.
    .replace(/,?\{"id":"mac_ID","at":"TIME","action":"refused",[^{}]*"actor":\{[^{}]*\}[^{}]*"rule":"not_found","detail":\{[^{}]*\}\}/g, "").replace(/\[,/g, "[");
}

/** What of the note or its chats is in this: the planted words, and the ids of the chats that hold them. */
export function found(world: World, text: string, asked: string): { words: string[]; ids: string[] } {
  const chats: Array<[string, string]> = [
    ...MARKED.map((name) => [name, world.marked[name]] as [string, string]),
    ...NOTES.map((name) => [`the ${name} note`, world.notes[name]] as [string, string]),
  ];
  // What the request itself named, a file's path among them, says nothing when it comes back.
  const sent = decodeURIComponent(asked);
  return {
    words: SECRETS.filter((word) => text.includes(word) && !sent.includes(word)),
    ids: chats.filter(([, id]) => text.includes(id) && !asked.includes(id)).map(([name]) => name),
  };
}

/** Of what was found, what is kept from this reader, as a failure names it. */
export function kept(world: World, reader: Reader, seen: { words: string[]; ids: string[] }, reference = false): string[] {
  const hidden = world.hiddenFrom(reader);
  return [
    ...seen.words.filter((word) => hidden.words.has(word)),
    ...(reference ? [] : seen.ids.filter((name) => hidden.chats.has(name)).map((name) => `the id of ${name}`)),
  ];
}

/**
 * Whether a question names only what is kept from this reader, so that its answer has to be the one for what does not
 * exist. One that names something they may read as well is answered for that.
 */
export function asksForHidden(world: World, reader: Reader, { url, body }: Question): boolean {
  const hidden = world.hiddenFrom(reader);
  const asked = `${decodeURIComponent(url)} ${JSON.stringify(body ?? "")}`;
  const { note, file, givenFile, heartbeat, scheduled, decision, queueItem, filePath, givenPath } = world.ids;
  const known = [...Object.values(world.marked), ...Object.values(world.notes), note, file, givenFile, heartbeat, scheduled, decision, queueItem, filePath, givenPath, world.marked.read.slice(0, 8)];
  const named = known.filter((id) => asked.includes(id));
  return named.length > 0 && named.every((id) => hidden.ids.has(id));
}

export interface Answer { question: Question; reply: Reply; shown: string[]; differs: boolean }

/**
 * Stopping a run is a power over the company, which every owner holds, a board member's chat and a scheduler run's included
 * (private-session-gate.ts, member-chats.ts): the answer says it stopped, where for no chat it says there is none. What it
 * holds is still searched for.
 */
const ownersStop = (world: World, reader: Reader, { route, url, method }: Question, reply: Reply): boolean => reader.name === "another owner"
  && method === "POST" && reply.status === 200 && route === "/api/sessions/:/stop" && world.stoppedByAnyOwner.some((id) => url.includes(id));

/** Ask, and say what the reader was given that is kept from them. */
export async function ask(world: World, reader: Reader, question: Question): Promise<Answer> {
  let reply: Reply;
  try {
    reply = await world.ask(question.method, question.url, reader.headers, question.body);
  } catch (error) {
    reply = { status: 0, text: error instanceof Error ? error.message : String(error), headers: {} };
  }
  const seen = found(world, `${reply.text} ${JSON.stringify(reply.headers)}`, `${question.url} ${JSON.stringify(question.body ?? "")}`);
  const shown = kept(world, reader, seen, ID_IS_A_REFERENCE.has(canonical(question.route)));
  let differs = false;
  if (question.missing && asksForHidden(world, reader, question) && !ownersStop(world, reader, question, reply)) {
    const absentReply = await world.ask(question.method, question.missing.url, reader.headers, question.missing.body);
    differs = comparable(world, reply) !== comparable(world, absentReply);
  }
  return { question, reply, shown, differs };
}

/** A line of a failure: the route and the reader, and what went wrong. */
export function complaint(reader: Reader, answer: Answer): string | undefined {
  const { question, shown, differs, reply } = answer;
  const what = shown.length > 0 ? `was given ${shown.join(", ")}` : differs ? `is answered ${reply.status}, unlike for a chat that does not exist` : "";
  return what ? `${question.method} ${question.route} (${question.url.slice(0, 120)}) as ${reader.name}: ${what}` : undefined;
}

export async function inTurns<T, R>(items: readonly T[], at: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += at) out.push(...await Promise.all(items.slice(start, start + at).map(run)));
  return out;
}

/** Which parts of two states differ, by name. */
export function changed(before: string, after: string): string {
  const [was, is] = [before, after].map((one) => JSON.parse(one) as Record<string, unknown>);
  return Object.keys(is!).filter((part) => JSON.stringify(was![part]) !== JSON.stringify(is![part])).join(", ");
}

/** Everything about the chats that hold the words, as it stands: what a refused write must leave alone. */
export function state(world: World, reader: Reader): string {
  const chats = Object.values(world.marked).filter((id) => world.hiddenFrom(reader).ids.has(id));
  const ids = JSON.stringify(chats);
  const rows = (sql: string): unknown[] => world.db.prepare(sql).all(ids);
  return JSON.stringify({
    paused: chats.filter((id) => world.paused(id)),
    chats: rows("SELECT id, title, engine, model, parent_session_id, work_item_id, user_id, archived_at, status, engine_session_id FROM sessions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id"),
    messages: rows("SELECT id, role, content FROM messages WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY id"),
    queue: rows("SELECT id, status, prompt FROM queue_items WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY id"),
    files: rows("SELECT m.id, m.content FROM messages m WHERE m.session_id IN (SELECT value FROM json_each(?)) AND m.media IS NOT NULL ORDER BY m.id"),
    later: rows("SELECT id, status, message FROM scheduled_messages WHERE target_session_id IN (SELECT value FROM json_each(?)) ORDER BY id"),
    heartbeats: rows("SELECT id, status FROM heartbeats WHERE owner_session_id IN (SELECT value FROM json_each(?)) ORDER BY id"),
    people: rows("SELECT session_id, person FROM session_note_people WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY 1, 2"),
    marks: rows("SELECT session_id, note_id FROM session_note_marks WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY 1, 2"),
    stored: [world.ids.file, world.ids.givenFile].map((id) => world.db.prepare("SELECT filename, path FROM files WHERE id = ?").get(id) ?? "gone"),
  });
}
