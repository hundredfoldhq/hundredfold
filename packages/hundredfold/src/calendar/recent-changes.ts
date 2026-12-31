import type { Database as DatabaseType } from "better-sqlite3";
import { heldChangeLabels } from "../gateway/held/annotation.js";
import { mayTellOn, projectName } from "../gateway/project-events.js";
import { getWorkItem } from "../work-items/store.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { CHANGE_SELECT } from "./change-log.js";
import { parseChange, type CalendarChange, type ChangeSource } from "./changes.js";
import { eventOfChange } from "./google/event-changes.js";
import { hearRunSession } from "./privacy/calendar-replies.js";
import { personSlots, readsExternalEvents, type Visibility } from "./privacy/readable.js";
import { hearWords, wordsOfChanges, type ChangeWords, type WordSet } from "./privacy/words.js";
import { readRun } from "./runs/store.js";
import { ownerStanding } from "./series-access.js";
import { readSeries } from "./series.js";
import { isUndoable, todoOfChange } from "./undo-change.js";

/**
 * "Recent changes" (FR-072): what anyone but the calendar's owner changed on it, newest first, as one reader may have
 * it. A change about a Todo they may not read is left out, and a run's words are kept from a reader who is not on
 * every private board its session carries (`hearRunSession`).
 */

/** How far back a page looks for rows its reader may see. */
const SCAN_LIMIT = 1000;

const RUN_ACTOR = "run:";

/** Whether this reader reads a board: a person by their standing on it, anyone else by the private-board rules. */
const readsBoard = (db: DatabaseType, visibility: Visibility, owner: string, board: unknown): boolean =>
  typeof board === "string" && visibility.canReadBoard(board)
  && (visibility.reader.kind !== "person" || ownerStanding(db, owner, board) !== "none");

/** Whether this reader may be told of the change at all. A repeating Todo's carries its title, on its board; an external
 *  event's names the event, which takes reading that calendar's events, and the Todo it had. */
export function mayReadChange(db: DatabaseType, visibility: Visibility, change: CalendarChange): boolean {
  if (change.entity === "event" && !readsExternalEvents(db, visibility.reader, change.owner)) return false;
  const todoId = todoOfChange(change);
  if (todoId !== undefined) return visibility.canReadTodo(todoId);
  if (change.entity !== "series") return true;
  return [change.before, change.after].every((image) => !image || readsBoard(db, visibility, change.owner, image.board));
}

/** The series' own row for a Todo it made: the Todo's row, of the same change set, says so already. */
const isRepeated = ({ entity, after }: CalendarChange): boolean => entity === "series" && after?.occurrence !== undefined;

/**
 * What a change was before or after, as it is listed. A block's carries the reason written on the block, which may be an
 * earlier run's words, and that run. A skip's carries the board its Todo was on then, which may be one its reader is not on.
 */
function listed(image: CalendarChange["before"], todoId: string | undefined): CalendarChange["before"] {
  if (!image) return null;
  const { reason: _reason, runId: _runId, ...rest } = image;
  if (todoId === undefined) return rest;
  const { board: _board, ...about } = rest;
  return about;
}

function reasonFor(db: DatabaseType, visibility: Visibility, change: CalendarChange, heard: Set<string>): string | null {
  if (!visibility.anyMarked || !change.reason || !change.actor.startsWith(RUN_ACTOR)) return change.reason;
  const run = readRun(db, change.actor.slice(RUN_ACTOR.length));
  return run && hearRunSession(db, visibility, run.sessionId, heard) ? change.reason : null;
}

/**
 * An image with the private words this reader may have put back in it (C57.1). The record holds none: a field it has
 * no words for, or whose words this reader may not read, stays as the record has it, which is null.
 */
function withWords(
  db: DatabaseType, visibility: Visibility, image: CalendarChange["before"], held: WordSet | undefined, heard: Set<string>,
): CalendarChange["before"] {
  if (!image || !held) return image;
  const given = [...held].flatMap(([field, words]) => (field in image ? [[field, hearWords(db, visibility, words, heard)] as const] : []));
  return { ...image, ...Object.fromEntries(given.filter(([, words]) => words !== undefined)) };
}

/**
 * A change's reason as this reader may have it, and whether one is being held back from them: private words kept apart from the
 * record that they may not read, or a run's words whose session carried a board they are not on. A reply that says only `null`
 * would read as no reason given.
 */
function reasonOf(
  db: DatabaseType, visibility: Visibility, change: CalendarChange, held: ChangeWords | undefined, heard: Set<string>,
): { reason: string | null; reasonWithheld?: true } {
  const spoken = hearWords(db, visibility, held?.reason, heard);
  if (spoken !== undefined) return { reason: spoken };
  const reason = reasonFor(db, visibility, change, heard);
  const heldBack = reason === null && (held?.reason !== undefined || Boolean(change.reason));
  return heldBack ? { reason: null, reasonWithheld: true } : { reason };
}

type Image = CalendarChange["before"];

/**
 * A repeating Todo's two images with its project by name for this reader, and never by id: a change keeps the id, as the
 * Todo's history does (specs/018-todo-projects, Events). Neither says anything of a project where the reader may be told
 * neither's.
 */
function withProjects(db: DatabaseType, visibility: Visibility, change: CalendarChange, images: Image[]): Image[] {
  if (change.entity !== "series") return images;
  const tell = mayTellOn(visibility, readSeries(db, change.entityId)?.board);
  const read = images.map((image) => {
    const template = image?.template as { projectId?: string } | undefined;
    if (!image || !template) return { image, project: null };
    const { projectId, ...rest } = template;
    return { image: { ...image, template: rest }, project: projectName(projectId, "", tell) };
  });
  if (read.every(({ project }) => !project)) return read.map(({ image }) => image);
  return read.map(({ image, project }) => image && { ...image, project: project && { ref: project.ref, name: project.name } });
}

/** The images and the reason of a change as this reader may have them: with the private words they may read put back in. */
function told(db: DatabaseType, visibility: Visibility, change: CalendarChange, held: ChangeWords | undefined, heard: Set<string>) {
  const todoId = todoOfChange(change);
  const [before, after] = withProjects(db, visibility, change, [
    withWords(db, visibility, listed(change.before, todoId), held?.before, heard),
    withWords(db, visibility, listed(change.after, todoId), held?.after, heard),
  ]);
  return { before, after, ...reasonOf(db, visibility, change, held, heard) };
}

export interface ChangesQuery {
  owner: string;
  limit: number;
  /** Changes after this instant only. */
  since: string | null;
  source: ChangeSource | null;
}

export function recentChanges(db: DatabaseType, visibility: Visibility, query: ChangesQuery, heard: Set<string>) {
  // The owner under any slot they hold: an instance owner is recorded as `@operator` on the Todos of their own calendar.
  const own = JSON.stringify([query.owner, ...personSlots(db, memberIdOf(query.owner))]);
  const rows = db.prepare(
    `${CHANGE_SELECT} WHERE owner = ? AND at > ? AND actor NOT IN (SELECT value FROM json_each(?)) AND (? IS NULL OR source = ?)
      ORDER BY at DESC, rowid DESC LIMIT ${SCAN_LIMIT}`,
  ).all(query.owner, query.since ?? "", own, query.source, query.source).map(parseChange);
  const page = rows.filter((change) => !isRepeated(change) && mayReadChange(db, visibility, change)).slice(0, query.limit);
  const kept = wordsOfChanges(db, page.map((change) => change.id));
  const labels = heldChangeLabels(db, page);
  return page.map((change) => {
    const { id, at, actor, source, entity, entityId } = change;
    const todoId = todoOfChange(change);
    const held = kept.get(id);
    return {
      id, at, actor, source, entity, entityId,
      // Who a board member's employee was, in the words a Todo's events use; the actor stays the employee's slug.
      ...(labels.has(id) ? { actorLabel: labels.get(id) } : {}),
      ...told(db, visibility, change, held, heard), undoable: isUndoable(db, change),
      // Named apart from the actor, which a member reads as a plain word.
      ...(actor.startsWith(RUN_ACTOR) ? { runId: actor.slice(RUN_ACTOR.length) } : {}),
      ...(todoId === undefined ? {} : { todoId, title: getWorkItem(todoId)?.title ?? null }),
      ...(entity === "event" && todoId === undefined ? { title: eventOfChange(db, change)?.title ?? null } : {}),
    };
  });
}
