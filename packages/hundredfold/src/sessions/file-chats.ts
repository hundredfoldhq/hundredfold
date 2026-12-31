import fs from "node:fs";
import path from "node:path";
import type { Database as DatabaseType } from "better-sqlite3";
import { FILES_DIR, UPLOADS_DIR } from "../shared/paths.js";
import type { FileMeta } from "./file-registry.js";

/**
 * The chats a stored file is in: the one whose upload folder holds it (`uploads/<date>/<session id>/`), and every one it
 * was given to (`file_chats`). This module only says which; who may read them is `calendar/privacy/file-access.ts`.
 *
 * A row outlives its chat, as the chat's private marks do, so deleting a chat opens none of its files. A file with
 * neither is in no chat: one uploaded and not yet sent, or stored by a path of the caller's own.
 */

const DATE_FOLDER = /^\d{4}-\d{2}-\d{2}$/;

function realOf(target: string): string | undefined {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return undefined;
  }
}

/** Where a path is under a root, by the root's own name or by where that leads; undefined when it is not under it. */
function partsUnder(root: string, target: string): string[] | undefined {
  for (const base of new Set([path.resolve(root), realOf(root)])) {
    const relative = base === undefined ? "" : path.relative(base, target);
    if (relative && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..") return relative.split(path.sep);
  }
  return undefined;
}

/** The chat whose upload folder this path is, or is in. */
export function chatOfFolder(target: string | null): string | undefined {
  const parts = target ? partsUnder(UPLOADS_DIR, path.resolve(target)) : undefined;
  return parts && DATE_FOLDER.test(parts[0]) ? parts[1] : undefined;
}

const chatsGiven = (db: DatabaseType, fileId: string): string[] =>
  db.prepare("SELECT session_id FROM file_chats WHERE file_id = ?").pluck().all(fileId) as string[];

/** The chats a file is in, sorted by nothing: the first is the one it is stored under, where there is one. */
export function chatsOfFile(db: DatabaseType, file: Pick<FileMeta, "id" | "path">, given = chatsGiven(db, file.id)): string[] {
  const stored = chatOfFolder(file.path);
  return stored === undefined ? given : [stored, ...given];
}

/** `chatsOfFile` for the rows of a list: what was given is read once for all of them. */
export function chatsOfFiles(db: DatabaseType): (file: FileMeta) => string[] {
  const given = new Map<string, string[]>();
  for (const row of db.prepare("SELECT file_id, session_id FROM file_chats").all() as Array<{ file_id: string; session_id: string }>) {
    given.set(row.file_id, [...given.get(row.file_id) ?? [], row.session_id]);
  }
  return (file) => chatsOfFile(db, file, given.get(file.id) ?? []);
}

/**
 * The chats behind a path in the store: its upload folder's, and those of every file recorded at it or, under
 * `files/<id>/`, named by it. A path with no record is judged by its folder alone.
 */
export function chatsOfPath(db: DatabaseType, target: string): string[] {
  const upload = partsUnder(UPLOADS_DIR, target);
  const managed = partsUnder(FILES_DIR, target);
  const names = [target, ...(upload ? [path.join(UPLOADS_DIR, ...upload)] : []), ...(managed ? [path.join(FILES_DIR, ...managed)] : [])];
  const files = db.prepare("SELECT id, path FROM files WHERE id = ? OR path IN (SELECT value FROM json_each(?))")
    .all(managed?.[0] ?? "", JSON.stringify(names)) as Array<Pick<FileMeta, "id" | "path">>;
  const folder = chatOfFolder(target);
  return [...new Set([...(folder === undefined ? [] : [folder]), ...files.flatMap((file) => chatsOfFile(db, file))])];
}

/** Files given to a chat with no message that shows them: an agent's send carries their paths and stores no media. */
export function recordFilesGiven(db: DatabaseType, fileIds: unknown, sessionId: string): void {
  if (!Array.isArray(fileIds)) return;
  const record = db.prepare("INSERT OR IGNORE INTO file_chats (file_id, session_id) SELECT id, ? FROM files WHERE id = ?");
  for (const id of fileIds) if (typeof id === "string") record.run(sessionId, id);
}

/** A copy of a chat has the chat's files, the pictures its tool calls returned included, which no message's media names. */
export function copyFileChats(db: DatabaseType, from: string, to: string): void {
  db.prepare("INSERT OR IGNORE INTO file_chats (file_id, session_id) SELECT file_id, ? FROM file_chats WHERE session_id = ?").run(to, from);
  const stored = db.prepare("SELECT id, path FROM files WHERE instr(path, ?) > 0").all(from) as Array<Pick<FileMeta, "id" | "path">>;
  recordFilesGiven(db, stored.filter((file) => chatOfFolder(file.path) === from).map((file) => file.id), to);
}
