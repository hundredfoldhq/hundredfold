/** Entries and their history as the API answers them (contracts/memory-api.md, "The entry"). */
import type { Database } from "better-sqlite3";
import { getUserById } from "../accounts/users.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { getSession } from "../sessions/registry.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { projectOfTodo } from "../work-items/project-membership.js";
import type { ActivityRow } from "./activity.js";
import { isPrivateStore, shownStoreName } from "./access.js";
import { findEntry } from "./entries.js";
import type { ProvenanceViewer } from "./provenance.js";
import { ANOTHER_STORE } from "./refusals.js";
import { namedStore } from "./store-names.js";
import type { MemoryEntry, StoreId } from "./types.js";

export interface Presenting {
  db: Database;
  config: HundredfoldConfig;
  viewer: ProvenanceViewer;
}

export function personName(db: Database, slot: string | null): string {
  const userId = memberIdOf(slot);
  if (userId !== undefined) return getUserById(db, userId)?.displayName ?? "A former user";
  return slot === OPERATOR_ASSIGNEE ? "Operator" : "A signed-in device";
}

/** Reading the org is a walk of its files, so one answer to a request reads it once. */
const registries = new WeakMap<Presenting, ReturnType<typeof orgRegistry>>();

function registryOf(as: Presenting): ReturnType<typeof orgRegistry> {
  let registry = registries.get(as);
  if (!registry) registries.set(as, registry = orgRegistry(as.config));
  return registry;
}

function writerName(as: Presenting, kind: string, id: string | null): string {
  if (kind === "person") return personName(as.db, id);
  if (kind === "employee" && id !== null) return registryOf(as).get(id)?.displayName ?? id;
  return id ?? kind;
}

/** Who wrote an entry or did what a line says, as this viewer may be told: a board member is not told of strangers. */
function shownWho(as: Presenting, kind: string, id: string | null): { kind: string; id: string | null; name: string } {
  const told = id === null ? null : as.viewer.toldAs(id);
  if (told === id) return { kind, id, name: writerName(as, kind, id) };
  return { kind, id: told, name: told === "member" ? "A member" : told! };
}

/** The project of a Todo the viewer is shown, when they may be told its board's names. */
function projectFor({ viewer }: Presenting, todoId: string | null): { ref: string; name: string } | null {
  const project = todoId === null ? null : projectOfTodo(todoId);
  if (!project || !viewer.seesBoard(project.ref.slice(0, project.ref.indexOf(":")))) return null;
  return { ref: project.ref, name: project.name };
}

const shownTodo = ({ viewer }: Presenting, id: string | null): string | null => (id !== null && viewer.seesTodo(id) ? id : null);
const shownSession = ({ viewer }: Presenting, id: string | null): string | null => (id !== null && viewer.seesSession(id) ? id : null);

/** `entry.movedFrom` is already null unless its store was among those the service was given. */
export function presentEntry(as: Presenting, entry: MemoryEntry) {
  const sessionId = shownSession(as, entry.sessionId);
  const todoId = shownTodo(as, entry.todoId);
  const { writer } = entry;
  return {
    id: entry.id,
    store: entry.store,
    storeName: shownStoreName(as.db, entry.store),
    private: isPrivateStore(as.db, entry.store),
    text: entry.text,
    kind: entry.kind,
    writer: shownWho(as, writer.kind, writer.id),
    sessionId,
    sessionTitle: sessionId === null ? null : getSession(sessionId)?.title ?? null,
    todoId,
    project: projectFor(as, todoId),
    deposited: entry.deposited,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    version: entry.version,
    strength: entry.strength,
    recallCount: entry.recallCount,
    lastUsedAt: entry.lastUsedAt,
    pinned: entry.pinned,
    archivedAt: entry.archivedAt,
    archivedReason: entry.archivedReason,
    movedFrom: entry.movedFrom,
    indexed: entry.indexed,
  };
}

/** The short form a recall answers: the project by name, the writer as one word. */
export function presentRecalled(as: Presenting, entry: MemoryEntry) {
  const { writer } = entry;
  return {
    id: entry.id,
    store: entry.store,
    text: entry.text,
    kind: entry.kind,
    project: projectFor(as, shownTodo(as, entry.todoId))?.name ?? null,
    writer: writer.kind === "person" ? writerName(as, writer.kind, writer.id) : writer.id ?? writer.kind,
    createdAt: entry.createdAt,
    strength: entry.strength,
    ...(isPrivateStore(as.db, entry.store) ? { private: true } : {}),
  };
}

/** A move is a line for each side. Whoever may read both is shown the `out` line alone. */
const isSecondLine = (row: ActivityRow, detail: Record<string, unknown> | null, readable: readonly StoreId[]): boolean =>
  row.action === "move" && detail?.direction === "in" && row.target !== null && readable.includes(row.target);

/**
 * The store a line names, which a refused request wrote as it liked: by id only to its readers, and alike whether it is
 * private, not theirs or no store.
 */
function shownTarget(target: string | null, readable: readonly StoreId[]): string | null {
  if (target === null) return null;
  const store = target === ANOTHER_STORE ? null : namedStore(target);
  return store !== null && readable.includes(store) ? store : ANOTHER_STORE;
}

/**
 * A refused request may name an entry of another store than the one it is filed under. Its readers are told which entry
 * only when that entry is one of theirs to read.
 */
function shownEntry({ db }: Presenting, row: ActivityRow, readable: readonly StoreId[]): string | null {
  if (row.action !== "refused" || row.entry_id === null) return row.entry_id;
  const store = findEntry(db, row.entry_id)?.store;
  return store !== undefined && readable.includes(store) ? row.entry_id : null;
}

/** One line filed under a store the viewer may read. `readable` is every store they may read. */
export function presentLine(as: Presenting, row: ActivityRow, readable: readonly StoreId[]) {
  return {
    id: row.ref,
    at: row.at,
    action: row.action,
    entryId: shownEntry(as, row, readable),
    store: row.store,
    target: shownTarget(row.target, readable),
    actor: row.actor_kind === null ? null : shownWho(as, row.actor_kind, row.actor),
    sessionId: shownSession(as, row.session_id),
    todoId: shownTodo(as, row.todo_id),
    rule: row.rule,
    detail: detailOf(row),
  };
}

const detailOf = (row: ActivityRow): Record<string, unknown> | null =>
  row.detail === null ? null : (JSON.parse(row.detail) as Record<string, unknown>);

/** The lines filed under a store the viewer may read, and no others. */
export function presentHistory(as: Presenting, rows: readonly ActivityRow[], readable: readonly StoreId[]) {
  return rows.flatMap((row) => {
    if (row.store === null || !readable.includes(row.store)) return [];
    return isSecondLine(row, detailOf(row), readable) ? [] : [presentLine(as, row, readable)];
  });
}
