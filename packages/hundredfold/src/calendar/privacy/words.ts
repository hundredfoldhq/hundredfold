import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import type { CalendarCaller } from "../caller.js";
import { boardOfCalendarWords } from "./boards.js";
import { boardsOfSession, recordMarks } from "./marks.js";
import { privateBoards, type Visibility } from "./readable.js";

/**
 * Private words (plan calls C56 and C57): what a session carrying private content gave as a title or a reason on a
 * calendar that people off its boards read. They are kept in `calendar_private_words`, never in the row they belong to
 * or in the change log, so every reader that does not ask here finds null and shows "Busy" or no reason. A reader that
 * does ask is given them only when it may read every board they came from.
 *
 * A new kind of words is one entry in `PRIVATE_FIELDS` and a patch on the write that makes it (`WordPatch`); the change
 * set (`changes.ts`) then keeps its before and after beside the record, and undo puts them back.
 */

/** The fields of each thing that can hold private words. */
export const PRIVATE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  busy: ["title", "reason"],
  override: ["reason"],
};

export interface Words {
  words: string;
  /** The private boards they came from: the writer's marks when it wrote them. */
  boards: string[];
}

/** The words of one thing, by field. */
export type WordSet = Map<string, Words>;

/** What a write does to a thing's words: a field with words sets them, one with null clears them, one left out stays. */
export type WordPatch = Map<string, Words | null>;

/** What a change did to a thing's words, kept beside its record. */
export interface Held {
  before: WordSet;
  after: WordSet;
}

export interface Thing {
  owner: string;
  entity: string;
  id: string;
}

type Side = "live" | "before" | "after" | "reason";

interface Row {
  entity: string;
  entityId: string;
  field: string;
  words: string;
  boards: string;
}

const COLUMNS = "entity, entity_id AS entityId, field, words, boards";

const wordsOf = (row: Row): Words => ({ words: row.words, boards: JSON.parse(row.boards) as string[] });

const asSet = (rows: Row[]): WordSet => new Map(rows.map((row) => [row.field, wordsOf(row)]));

const newId = (): string => `pw_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

/* ── Writing ────────────────────────────────────────────────────────────────── */

/**
 * The private boards the words of a write go under, or undefined when they are ordinary words: a person's, an
 * unmarked session's, and a marked one's on a member's calendar whose only readers are on the board it carries (C44.2).
 */
export function wordsBoards(db: DatabaseType, caller: CalendarCaller, owner: string): string[] | undefined {
  if (caller.kind !== "session") return undefined;
  const marks = boardsOfSession(db, caller.sessionId);
  if (marks.length === 0) return undefined;
  const calendar = boardOfCalendarWords(db, owner);
  return calendar !== undefined && marks.every((mark) => mark === calendar) ? undefined : marks;
}

export const liveWords = (db: DatabaseType, entity: string, id: string): WordSet =>
  asSet(db.prepare(`SELECT ${COLUMNS} FROM calendar_private_words WHERE side = 'live' AND entity = ? AND entity_id = ?`).all(entity, id) as Row[]);

/** Every thing of one kind on a calendar that has live words, by id. */
export function liveWordsOf(db: DatabaseType, owner: string, entity: string): Map<string, WordSet> {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM calendar_private_words WHERE side = 'live' AND owner = ? AND entity = ?`).all(owner, entity) as Row[];
  const byId = new Map<string, Row[]>();
  for (const row of rows) byId.set(row.entityId, [...byId.get(row.entityId) ?? [], row]);
  return new Map([...byId].map(([id, found]) => [id, asSet(found)]));
}

/** Apply a write's patch to a thing's live words: each field it names is replaced, or cleared when its words are null. */
export function setLiveWords(db: DatabaseType, thing: Thing, patch: WordPatch): void {
  const at = new Date().toISOString();
  for (const [field, given] of patch) {
    db.prepare("DELETE FROM calendar_private_words WHERE side = 'live' AND entity = ? AND entity_id = ? AND field = ?").run(thing.entity, thing.id, field);
    if (!given) continue;
    db.prepare(
      `INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, change_id, words, boards, created_at)
       VALUES (?, ?, ?, ?, ?, 'live', NULL, ?, ?, ?)`,
    ).run(newId(), thing.owner, thing.entity, thing.id, field, given.words, JSON.stringify(given.boards), at);
  }
}

/** The thing is gone: its live words go with it, and stay only as the change that removed it holds them. */
export function dropLiveWords(db: DatabaseType, thing: Thing): void {
  db.prepare("DELETE FROM calendar_private_words WHERE side = 'live' AND entity = ? AND entity_id = ?").run(thing.entity, thing.id);
}

export interface RecordedChange {
  id: string;
  owner: string;
  entity: string;
  entityId: string;
}

function keep(db: DatabaseType, change: RecordedChange, side: Exclude<Side, "live">, field: string, given: Words): void {
  db.prepare(
    `INSERT INTO calendar_private_words (id, owner, entity, entity_id, field, side, change_id, words, boards, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(newId(), change.owner, change.entity, change.entityId, field, side, change.id, given.words, JSON.stringify(given.boards), new Date().toISOString());
}

/** Keep what a change's images left out: the words as they were before it and after it. */
export function keepSides(db: DatabaseType, change: RecordedChange, held: Held): void {
  for (const [field, given] of held.before) keep(db, change, "before", field, given);
  for (const [field, given] of held.after) keep(db, change, "after", field, given);
}

/** Keep the words the change was given as its reason. */
export const keepReason = (db: DatabaseType, change: RecordedChange, given: Words): void => keep(db, change, "reason", "reason", given);

/**
 * Let go of what a change held for undoing it, once it can no longer be undone (C57.2). Its own reason stays: that is
 * part of what the record says, and Recent changes still lists it.
 */
export function dropHeld(db: DatabaseType, changeId: string): void {
  db.prepare("DELETE FROM calendar_private_words WHERE change_id = ? AND side IN ('before', 'after')").run(changeId);
}

/* ── Reading what a change held ─────────────────────────────────────────────── */

export const heldWords = (db: DatabaseType, changeId: string, side: "before" | "after"): WordSet =>
  asSet(db.prepare(`SELECT ${COLUMNS} FROM calendar_private_words WHERE change_id = ? AND side = ?`).all(changeId, side) as Row[]);

export function reasonWords(db: DatabaseType, changeId: string): Words | undefined {
  const row = db.prepare(`SELECT ${COLUMNS} FROM calendar_private_words WHERE change_id = ? AND side = 'reason'`).get(changeId) as Row | undefined;
  return row && wordsOf(row);
}

export interface ChangeWords {
  before: WordSet;
  after: WordSet;
  reason?: Words;
}

/** What each of these changes holds beside its record, by change; a change that holds none is not in it. */
export function wordsOfChanges(db: DatabaseType, ids: readonly string[]): Map<string, ChangeWords> {
  if (ids.length === 0) return new Map();
  const rows = db.prepare(
    `SELECT change_id AS changeId, side, ${COLUMNS} FROM calendar_private_words WHERE change_id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(ids)) as Array<Row & { changeId: string; side: Side }>;
  const held = new Map<string, ChangeWords>();
  for (const row of rows) {
    const at: ChangeWords = held.get(row.changeId) ?? { before: new Map(), after: new Map() };
    if (row.side === "reason") at.reason = wordsOf(row);
    else if (row.side === "before" || row.side === "after") at[row.side].set(row.field, wordsOf(row));
    held.set(row.changeId, at);
  }
  return held;
}

/** Whether two sets say the same words from the same boards. */
export function sameWords(one: WordSet, other: WordSet): boolean {
  if (one.size !== other.size) return false;
  const key = (given: Words) => JSON.stringify([given.words, [...given.boards].sort()]);
  return [...one].every(([field, given]) => other.has(field) && key(other.get(field)!) === key(given));
}

/** The patch that gives a thing the words a set holds, and clears every field of its kind the set does not. */
export function patchTo(entity: string, set: WordSet): WordPatch {
  return new Map((PRIVATE_FIELDS[entity] ?? []).map((field) => [field, set.get(field) ?? null]));
}

/* ── Who may read them ──────────────────────────────────────────────────────── */

/** A board still holds words only while it is private and, for a person's own, while that person's account is. */
function holdsWords(db: DatabaseType, board: string): boolean {
  const held = privateBoards(db).get(board);
  if (!held) return false;
  const person = held.personalOwner === null ? undefined : memberIdOf(held.personalOwner);
  return person === undefined || getUserById(db, person)?.status === "active";
}

/** What each reader was told of each board, so a calendar with many words asks once per board. */
const OPENED = new WeakMap<Visibility, Map<string, boolean>>();

function opens(db: DatabaseType, visibility: Visibility, board: string): boolean {
  const asked = OPENED.get(visibility) ?? new Map<string, boolean>();
  OPENED.set(visibility, asked);
  const known = asked.get(board);
  if (known !== undefined) return known;
  const answer = holdsWords(db, board) && visibility.canReadBoard(board);
  asked.set(board, answer);
  return answer;
}

/**
 * Whether this reader may be given words from these boards: it reads every one of them, `Visibility` deciding, and every
 * one is still private and has its account. Boards that were deleted or made open read to nobody (call C56.3).
 */
export function mayReadWords(db: DatabaseType, visibility: Visibility, given: Words): boolean {
  return given.boards.length > 0 && given.boards.every((board) => opens(db, visibility, board));
}

/** The boards a reply's words came from, kept for the notice the reply opens with (`calendar-replies.ts`), by the set `heard`. */
const HEARD_BOARDS = new WeakMap<ReadonlySet<string>, Set<string>>();

export const heardBoards = (heard: ReadonlySet<string>): ReadonlySet<string> => HEARD_BOARDS.get(heard) ?? new Set();

/**
 * The words, if this reader may have them. A session given them takes those boards' marks (FR-078, C44.4), and the reply
 * is told to open with the notice.
 */
export function hearWords(db: DatabaseType, visibility: Visibility, given: Words | undefined, heard: Set<string>): string | undefined {
  if (!given || !mayReadWords(db, visibility, given)) return undefined;
  if (visibility.reader.kind === "session") recordMarks(db, visibility.reader.sessionId, given.boards);
  const noted = HEARD_BOARDS.get(heard) ?? new Set<string>();
  for (const board of given.boards) noted.add(board);
  HEARD_BOARDS.set(heard, noted);
  return given.words;
}
