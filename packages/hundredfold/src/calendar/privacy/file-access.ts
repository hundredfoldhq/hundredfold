import fs from "node:fs";
import path from "node:path";
import { getFile, type FileMeta } from "../../sessions/file-registry.js";
import { chatsOfFile, chatsOfFiles, chatsOfPath } from "../../sessions/file-chats.js";
import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import type { Visibility } from "./readable.js";
import { closedRunSessions } from "./run-sessions.js";
import { canReadSession, hiddenSessionIds } from "./session-access.js";
import { privateBoardsCarried } from "./detect.js";
import { matchRoute, type ParsedRoute } from "../../gateway/route-helpers.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";

/**
 * Who may read a stored file: whoever may read one of the chats it is in, and for a file in no chat, whoever could before.
 * Every route that lists, opens, hands on or deletes one asks here, and here asks `canReadSession`, so a rule about who
 * reads a chat holds for its files. A file kept from the reader is answered as one that does not exist.
 *
 * Made for one request. While no chat is closed to the reader it looks nothing up.
 */
export class FileAccess {
  private readonly chats = new Map<string, boolean>();
  private closing: boolean | undefined;

  constructor(private readonly visibility: Visibility) {}

  /** Whether any chat could be closed to this reader: a board is private, or somebody's run or chat is theirs alone. */
  private get someClosed(): boolean {
    return (this.closing ??= this.visibility.active || closedRunSessions(initDb(), () => this.visibility.reader).length > 0);
  }

  private readsChat(id: string): boolean {
    let answer = this.chats.get(id);
    // A deleted chat has no row and keeps its marks, which are asked by its id.
    if (answer === undefined) this.chats.set(id, answer = canReadSession(this.visibility, getSession(id) ?? { id }));
    return answer;
  }

  private readsOneOf(chats: readonly string[]): boolean {
    return chats.length === 0 || chats.some((id) => this.readsChat(id));
  }

  canRead(file: Pick<FileMeta, "id" | "path">): boolean {
    return !this.someClosed || this.readsOneOf(chatsOfFile(initDb(), file));
  }

  /** The file with this id, unless it is kept from the reader. */
  find(id: string): FileMeta | undefined {
    const file = getFile(id);
    return file && this.canRead(file) ? file : undefined;
  }

  /** The files a list shows: those in a chat a list of chats would show, which for an agent leaves out private ones it did not ask for. */
  listed(files: FileMeta[]): FileMeta[] {
    if (!this.someClosed) return files;
    const hidden = new Set(hiddenSessionIds(initDb(), this.visibility));
    if (hidden.size === 0) return files;
    const chatsOf = chatsOfFiles(initDb());
    return files.filter((file) => {
      const chats = chatsOf(file);
      return chats.length === 0 || chats.some((id) => !hidden.has(id));
    });
  }

  /** What a request may attach: the ids it names, less those of files kept from it. Anything that is no list is the route's to answer. */
  attachable(fileIds: unknown): unknown {
    if (!Array.isArray(fileIds) || !this.someClosed) return fileIds;
    return fileIds.filter((id) => typeof id !== "string" || !getFile(id) || this.find(id));
  }

  /** Whether a path on this machine may be read, by its name and by where it leads. One outside the store is not judged here. */
  canReadPath(target: string): boolean {
    if (!this.someClosed) return true;
    const named = path.resolve(target);
    let real = named;
    try {
      real = fs.realpathSync.native(named);
    } catch { /* nothing there: its name decides, so a guess in a closed chat's folder learns nothing */ }
    return [...new Set([named, real])].every((one) => this.readsOneOf(chatsOfPath(initDb(), one)));
  }
}

function chatsOfRead({ pathname, url }: ParsedRoute): string[] {
  if (pathname === "/api/files/read") return chatsOfPath(initDb(), path.resolve(HUNDREDFOLD_HOME, url.searchParams.get("path") ?? ""));
  const id = (matchRoute("/api/files/:id", pathname) ?? matchRoute("/api/files/:id/meta", pathname))?.id;
  const file = id ? getFile(id) : undefined;
  return file ? chatsOfFile(initDb(), file) : [];
}

/**
 * The chats whose private content a read of a stored file hands over, so that a session given it is marked as if it had
 * read the chat (gateway/private-mark-recorder.ts). None when one of them carries nothing private: it is open there.
 */
export function chatsBehindFile(route: ParsedRoute): string[] {
  if (!route.pathname.startsWith("/api/files/")) return [];
  const chats = chatsOfRead(route);
  return chats.every((id) => privateBoardsCarried(initDb(), { sessions: [getSession(id) ?? { id }] }).length > 0) ? chats : [];
}
