import { createHash } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import type { RequestPerson } from "../../calendar/privacy/request-person.js";
import { isCalendarHookEvent, runnableHooks, type BoardHookConfig } from "../../shared/board-hooks-config.js";
import type { CronJob } from "../../shared/types.js";
import { commentAccountId, withCommentMeta } from "../../work-items/comment-meta.js";
import { isPersonSlot, memberIdentity } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { peopleBehindChat } from "./chat-people.js";

/**
 * Who wrote each text that can start or steer an agent (specs/025-notes-canvas, FR-030, plan.md P7). This is the only module
 * that reads or writes `text_authors`. Private notes are guarded by the record, so it errs one way: whoever cannot be named
 * is `unrecorded`, which closes a note, and a writer left out would open one.
 *
 * Every row carries a fingerprint of the text as its writer left it. A text that no longer matches the newest one was written
 * somewhere that kept no record (a file edited by hand, an older version of the gateway), and reads as `unrecorded` too. So a
 * write that records nothing is not mistaken for one by whoever wrote the text before it. Rows are never removed.
 */

export type TextKind = "todo" | "comment" | "project" | "series" | "cron" | "board_hook" | "calendar_hook";

/** One text: what kind it is, and the id (or, for a job or a hook, the name) it goes by. */
export interface TextRef {
  kind: TextKind;
  ref: string;
}

/**
 * The words, in a fixed order for their kind: a Todo's or a repeating Todo's title and body, a comment's body, a project's
 * name and description, a job's or a hook's name and prompt.
 */
export type TextParts = ReadonlyArray<string | null | undefined>;

/** Who to record: `@operator`, `user:<id>`, `unrecorded`, or `nobody`. */
export type TextWriters = readonly string[];

const UNRECORDED = "unrecorded";

/** For a writer nobody can name: an app, an outside calendar, an error's words. */
export const UNRECORDED_WRITERS: TextWriters = [UNRECORDED];

/**
 * For the gateway's own sentences made only of fixed words, ids, numbers, times, statuses and agents' names, and for words it
 * chose from a fixed set. Said in as many words: nothing becomes `nobody` by being left out.
 */
export const NOBODY_WRITERS: TextWriters = ["nobody"];

/** Persons and `unrecorded`, or `nobody` alone when that is what was said. An empty list is not proof that nobody wrote. */
function named(writers: readonly string[]): TextWriters {
  const people = writers.filter((writer) => writer !== "nobody").map((writer) => (isPersonSlot(writer) ? writer : UNRECORDED));
  if (people.length > 0) return [...new Set(people)];
  return writers.includes("nobody") ? NOBODY_WRITERS : UNRECORDED_WRITERS;
}

/** The person behind a request: an account, `@operator` for the gateway's own token, and otherwise nobody that can be named. */
export function writersOfPerson(person: RequestPerson): TextWriters {
  if (person.kind === "account") return [memberIdentity(person.userId)];
  return person.kind === "gateway" ? [OPERATOR_ASSIGNEE] : UNRECORDED_WRITERS;
}

/** What an agent writes is by everybody behind its chat. */
export function writersOfSession(db: DatabaseType, sessionId: string): TextWriters {
  return named(peopleBehindChat(db, sessionId));
}

/** What the gateway writes that quotes other texts is by whoever counts for those, as they are now. */
export function writersQuoting(...quoted: ReadonlyArray<readonly string[]>): TextWriters {
  return named(quoted.flat());
}

/** Of the words alone, so that what somebody was shown can be told from what is there now. */
export const fingerprintOf = (text: TextParts): string =>
  createHash("sha256").update(JSON.stringify(text.map((part) => part ?? ""))).digest("hex");

const newestFingerprint = (db: DatabaseType, { kind, ref }: TextRef): string | undefined =>
  db.prepare("SELECT fingerprint FROM text_authors WHERE kind = ? AND ref = ? ORDER BY id DESC LIMIT 1").pluck().get(kind, ref) as string | undefined;

function addRow(db: DatabaseType, { kind, ref }: TextRef, person: string, fingerprint: string): void {
  db.prepare("INSERT INTO text_authors (kind, ref, person, at, fingerprint) VALUES (?, ?, ?, ?, ?)")
    .run(kind, ref, person, new Date().toISOString(), fingerprint);
}

/**
 * Record one write. `before` is the text as it was, null for a text that is being made. If it is not the text last recorded,
 * `unrecorded` goes in first, so an edit never hides an unknown writer. `writers` are added only if the words changed: a job
 * switched off and on records nobody. Call it in the same transaction as the write where the text is in the database.
 */
export function recordText(db: DatabaseType, ref: TextRef, before: TextParts | null, after: TextParts, writers: TextWriters = UNRECORDED_WRITERS): void {
  db.transaction(() => {
    const last = newestFingerprint(db, ref);
    const was = before === null ? null : fingerprintOf(before);
    const is = fingerprintOf(after);
    const changed = was !== is;
    // An unchanged text with no record already reads as unrecorded: nothing to add.
    if (was !== null && was !== last && (changed || last !== undefined)) addRow(db, ref, UNRECORDED, was);
    if (changed) for (const writer of named(writers)) addRow(db, ref, writer, is);
  })();
}

export interface TextWriter {
  person: string;
  /** Set when somebody took the text on: a chat that started before it still counts this writer. */
  until: string | null;
}

/** Everybody recorded for a text, with `unrecorded` added when the text as it is now is not the one last recorded. */
export function writersOfText(db: DatabaseType, ref: TextRef, text: TextParts): TextWriter[] {
  const rows = db.prepare("SELECT person, until FROM text_authors WHERE kind = ? AND ref = ? ORDER BY id").all(ref.kind, ref.ref) as TextWriter[];
  return newestFingerprint(db, ref) === fingerprintOf(text) ? rows : [...rows, { person: UNRECORDED, until: null }];
}

/**
 * Take a text on (FR-031): every writer there is stops counting for chats from now on, and `person` wrote these words. A
 * writer `writersOfText` only makes up, for words with no record or not the ones recorded, is written down first, so that a
 * chat from before still counts somebody unknown. Whether it may be taken on is `take-on.ts`'s to say.
 */
export function takeText(db: DatabaseType, ref: TextRef, text: TextParts, person: string): void {
  db.transaction(() => {
    const is = fingerprintOf(text);
    if (newestFingerprint(db, ref) !== is) addRow(db, ref, UNRECORDED, is);
    db.prepare("UPDATE text_authors SET until = ? WHERE kind = ? AND ref = ? AND until IS NULL").run(new Date().toISOString(), ref.kind, ref.ref);
    addRow(db, ref, person, is);
  })();
}

/** Who counts for a text now: what a Todo the gateway makes from it takes over. */
export function writersNow(db: DatabaseType, ref: TextRef, text: TextParts): TextWriters {
  return named(writersOfText(db, ref, text).filter((writer) => writer.until === null).map((writer) => writer.person));
}

/** The account a comment from before the record was written under: only one that was kept, is a person's, and was never edited. */
function earlierWriter(db: DatabaseType, comment: { id: string; editedAt: string | null }): string {
  const account = commentAccountId(db, comment.id);
  const bySession = withCommentMeta(db, [comment])[0]!.sessionId;
  return comment.editedAt === null && !bySession && account && getUserById(db, account) ? memberIdentity(account) : UNRECORDED;
}

/** `writersOfText` for a comment, which may be older than the record, and whose words are gone once it is deleted. */
export function commentWriters(db: DatabaseType, comment: { id: string; body: string; editedAt: string | null; deletedAt: string | null }): TextWriter[] {
  const ref: TextRef = { kind: "comment", ref: comment.id };
  if (newestFingerprint(db, ref) === undefined) return [{ person: earlierWriter(db, comment), until: null }];
  if (!comment.deletedAt) return writersOfText(db, ref, [comment.body]);
  return db.prepare("SELECT person, until FROM text_authors WHERE kind = 'comment' AND ref = ? ORDER BY id").all(comment.id) as TextWriter[];
}

/** Who counts for a Todo's title and body now: what a sentence of the gateway's that quotes the title takes over. */
export function todoWritersNow(db: DatabaseType, todoId: string): TextWriters {
  const todo = db.prepare("SELECT title, body FROM work_items WHERE id = ?").get(todoId) as { title: string; body: string | null } | undefined;
  return todo ? writersNow(db, { kind: "todo", ref: todoId }, [todo.title, todo.body]) : UNRECORDED_WRITERS;
}

/** The same for a comment that is quoted. */
export function commentWritersNow(db: DatabaseType, comment: Parameters<typeof commentWriters>[1]): TextWriters {
  return named(commentWriters(db, comment).filter((writer) => writer.until === null).map((writer) => writer.person));
}

/* ── Jobs and hooks, whose words are in a file ──────────────────────────────── */

/** What of a cron job starts and steers its agent. */
type JobWords = Pick<CronJob, "id" | "name" | "prompt">;

export const cronRef = (id: string): TextRef => ({ kind: "cron", ref: id });
export const cronText = (job: Pick<CronJob, "name" | "prompt">): TextParts => [job.name, job.prompt];

/**
 * The jobs as they were and as a route just wrote them. Rows are kept here and never in `cron/jobs.json`, which anybody with
 * a shell can write. A job that is gone keeps its rows: a chat it started may still be about.
 */
export function recordCronJobs(db: DatabaseType, before: readonly JobWords[], after: readonly JobWords[], writers: TextWriters): void {
  const was = new Map(before.map((job) => [job.id, cronText(job)]));
  const now = new Map(after.map((job) => [job.id, cronText(job)]));
  db.transaction(() => {
    for (const [id, text] of now) recordText(db, cronRef(id), was.get(id) ?? null, text, writers);
    for (const [id, text] of was) if (!now.has(id)) recordText(db, cronRef(id), text, text);
  })();
}

export const hookText = (hook: Pick<BoardHookConfig, "name" | "action">): TextParts => [hook.name, hook.action?.spawn?.prompt ?? null];

/** A hook is a board hook, a calendar hook, or both, by the events it is set off by. */
function hookKinds(event: unknown): TextKind[] {
  const events = [event].flat();
  const calendar = events.filter((name) => typeof name === "string" && isCalendarHookEvent(name)).length;
  const kinds: TextKind[] = calendar < events.length ? ["board_hook"] : [];
  return calendar > 0 ? [...kinds, "calendar_hook"] : kinds;
}

type HookWords = { kinds: TextKind[]; text: TextParts };
/** One entry of the block, whether or not it is the one that runs. */
type HookEntry = HookWords & { name: string | null; prompt: string | null };

function hookEntry(entry: unknown): HookEntry {
  const hook = entry as Partial<BoardHookConfig> | null;
  const name = typeof hook?.name === "string" ? hook.name : null;
  const prompt = typeof hook?.action?.spawn?.prompt === "string" ? hook.action.spawn.prompt : null;
  return { name, prompt, kinds: hookKinds(hook?.event), text: [name, prompt] };
}

const hookList = (hooks: unknown): unknown[] => (Array.isArray(hooks) ? (hooks as unknown[]) : []);

/** A hook's words by its name. Where two have one name, the gateway runs the first that works, so that one is meant. */
function hookWords(hooks: unknown): Map<string, HookWords> {
  const list = hookList(hooks);
  const running = runnableHooks({ hooks: list }).map(({ hook }) => hook as unknown);
  const words = new Map<string, HookWords>();
  for (const { name, kinds, text } of [...running, ...list].map(hookEntry)) {
    if (name !== null && !words.has(name)) words.set(name, { kinds, text });
  }
  return words;
}

/** Who counts for the words of one entry as it stood. One with no name, or set off by nothing, has nothing they were recorded under. */
function entryWriters(db: DatabaseType, { name, kinds, text }: HookEntry): TextWriters {
  return name === null || kinds.length === 0 ? UNRECORDED_WRITERS : kinds.flatMap((kind) => writersNow(db, { kind, ref: name }, text));
}

/** The block as it was: every entry, shadowed ones too, and the words that run under each name. */
interface OldHooks { entries: HookEntry[]; running: Map<string, HookWords>; gone: HookEntry[] }

/** One text to record: the words before and after, and who is added if they differ. */
interface HookWrite { ref: TextRef; before: TextParts | null; after: TextParts; writers: TextWriters }

/**
 * Words that were already in the block, under any name, were not made by whoever saves it now: whoever counted for them
 * there counts for them still. A hook under a name, or for a kind of event, that was not there before may also be one of
 * the old ones renamed or moved: it starts with everybody recorded for what it may have been, and the writer is added only
 * if its words are new.
 */
function hookWrite(db: DatabaseType, ref: TextRef, text: TextParts, old: OldHooks, writers: TextWriters): HookWrite {
  const prompt = typeof text[1] === "string" ? text[1].trim() : null;
  const held = old.entries.filter((entry) => prompt !== null && entry.prompt?.trim() === prompt).flatMap((entry) => entryWriters(db, entry));
  const prior = old.running.get(ref.ref);
  if (prior?.kinds.includes(ref.kind)) return { ref, before: prior.text, after: text, writers: [...held, ...writers] };
  const sources: HookEntry[] = prior ? [{ name: ref.ref, prompt: null, ...prior }] : old.gone;
  const carried = [...held, ...sources.flatMap((source) => entryWriters(db, source))];
  const unchanged = sources.some((source) => fingerprintOf(source.text) === fingerprintOf(text));
  const all = [...carried, ...(unchanged ? [] : writers)];
  return { ref, before: null, after: text, writers: all.length > 0 ? all : writers };
}

/** Each hook that runs and starts an agent with words of its own, once by its name: the words its writers are recorded for. */
export function runningHooks(hooks: unknown): Array<{ name: string; prompt: string; kinds: TextKind[]; text: TextParts }> {
  const running = hookWords(hooks);
  return runnableHooks({ hooks: hookList(hooks) }).map(({ hook }) => hookEntry(hook)).flatMap(({ name, prompt }) => {
    const words = name === null || prompt === null ? undefined : running.get(name);
    if (!words) return [];
    running.delete(name!);
    return [{ name: name!, prompt: prompt!, ...words }];
  });
}

/** The `hooks` block as it was and as a route just wrote it. */
export function recordHooks(db: DatabaseType, before: unknown, after: unknown, writers: TextWriters): void {
  const running = hookWords(before);
  const now = hookWords(after);
  const entries = hookList(before).map(hookEntry);
  const old: OldHooks = { entries, running, gone: entries.filter((entry) => entry.name !== null && !now.has(entry.name)) };
  db.transaction(() => {
    // All looked up before anything is written, which would change what the record says of the old words.
    const writes = [...now].flatMap(([name, hook]) => hook.kinds.map((kind) => hookWrite(db, { kind, ref: name }, hook.text, old, writers)));
    for (const write of writes) recordText(db, write.ref, write.before, write.after, write.writers);
    for (const [name, hook] of running) {
      for (const kind of hook.kinds) {
        if (!now.get(name)?.kinds.includes(kind)) recordText(db, { kind, ref: name }, hook.text, hook.text);
      }
    }
  })();
}

/**
 * The jobs or hooks as they were just read from their file, whoever wrote it. Words that are not the ones last recorded get
 * `unrecorded`, so that putting the old words back does not forget that somebody else's were there.
 */
export function noticeCronJobs(db: DatabaseType, jobs: readonly JobWords[]): void {
  recordCronJobs(db, jobs, jobs, UNRECORDED_WRITERS);
}

export function noticeHooks(db: DatabaseType, hooks: unknown): void {
  recordHooks(db, hooks, hooks, UNRECORDED_WRITERS);
}
