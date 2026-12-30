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

/** Who to record: `@operator`, `user:<id>`, or `unrecorded`. */
export type TextWriters = readonly string[];

const UNRECORDED = "unrecorded";

/** For a writer nobody can name: an app, an outside calendar, the gateway's own sentences. */
export const UNRECORDED_WRITERS: TextWriters = [UNRECORDED];

/** Persons and `unrecorded` only. `nobody` is no writer; a list that names nobody at all is not proof that nobody wrote. */
function named(writers: readonly string[]): TextWriters {
  const people = writers.filter((writer) => writer !== "nobody").map((writer) => (isPersonSlot(writer) ? writer : UNRECORDED));
  return people.length > 0 ? [...new Set(people)] : UNRECORDED_WRITERS;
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

const fingerprintOf = (text: TextParts): string =>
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

/** A hook's words by its name. Where two have one name, the gateway runs the first that works, so that one is meant. */
function hookWords(hooks: unknown): Map<string, { kinds: TextKind[]; text: TextParts }> {
  const list = Array.isArray(hooks) ? (hooks as unknown[]) : [];
  const running = runnableHooks({ hooks: list }).map(({ hook }) => hook as unknown);
  const words = new Map<string, { kinds: TextKind[]; text: TextParts }>();
  for (const entry of [...running, ...list]) {
    const hook = entry as Partial<BoardHookConfig> | null;
    if (typeof hook?.name !== "string" || words.has(hook.name)) continue;
    const prompt = hook.action?.spawn?.prompt;
    words.set(hook.name, { kinds: hookKinds(hook.event), text: [hook.name, typeof prompt === "string" ? prompt : null] });
  }
  return words;
}

/**
 * The `hooks` block as it was and as a route just wrote it. A hook under a name, or for a kind of event, that was not there
 * before may be one of the old ones renamed or moved: it starts with everybody recorded for what it may have been, and the
 * writer is added only if its words are new.
 */
export function recordHooks(db: DatabaseType, before: unknown, after: unknown, writers: TextWriters): void {
  const was = hookWords(before);
  const now = hookWords(after);
  const gone = [...was].filter(([name]) => !now.has(name)).map(([name, hook]) => ({ ...hook, name }));
  db.transaction(() => {
    for (const [name, hook] of now) {
      const old = was.get(name);
      for (const kind of hook.kinds) {
        const ref: TextRef = { kind, ref: name };
        if (old?.kinds.includes(kind)) recordText(db, ref, old.text, hook.text, writers);
        else recordNewHook(db, ref, hook.text, old ? [{ ...old, name }] : gone, writers);
      }
    }
    for (const [name, hook] of was) {
      for (const kind of hook.kinds) {
        if (!now.get(name)?.kinds.includes(kind)) recordText(db, { kind, ref: name }, hook.text, hook.text);
      }
    }
  })();
}

function recordNewHook(db: DatabaseType, ref: TextRef, text: TextParts, sources: Array<{ name: string; kinds: TextKind[]; text: TextParts }>, writers: TextWriters): void {
  const carried = sources.flatMap((source) => source.kinds.flatMap((kind) => writersNow(db, { kind, ref: source.name }, source.text)));
  const unchanged = sources.some((source) => fingerprintOf(source.text) === fingerprintOf(text));
  const all = [...carried, ...(unchanged ? [] : writers)];
  recordText(db, ref, null, text, all.length > 0 ? all : writers);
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
