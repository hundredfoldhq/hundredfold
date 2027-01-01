import fs from "node:fs";
import path from "node:path";
import { getFile, type FileMeta } from "../../sessions/file-registry.js";
import { chatsOfFile, chatsOfFiles, chatsOfPath, recordFileStored } from "../../sessions/file-chats.js";
import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import type { Visibility } from "./readable.js";
import { closedOwnerOf, closedRunSessions } from "./run-sessions.js";
import { canReadSession, hiddenSessionIds } from "./session-access.js";
import { notesCarried, privateBoardsCarried } from "./detect.js";
import { inheritMarks, inheritNoteMarks, notesHandedOn, recordMarks, recordNoteMarks } from "./marks.js";
import { mayPutFileInto } from "../../gateway/private-session-gate.js";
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

  /** Whether any chat could be closed to this reader: a board is private or a chat has read a note, or somebody's run or chat is theirs alone. */
  private get someClosed(): boolean {
    return (this.closing ??= this.visibility.anyMarked || closedRunSessions(initDb(), () => this.visibility.reader).length > 0);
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

  /**
   * The reader, a session, gives these files to a chat. Doing so hands on what is in them, so where that is private or of a
   * note the sender is marked as if it had read them, and the chat takes what the sender hands on (marks.ts): otherwise a
   * file sent from a closed chat to an open one would be everybody's. Called as the files are given, whatever the request
   * answers. A person who gives a file away means to, and marks nothing.
   */
  markGiven(fileIds: unknown, to: string): void {
    const { reader } = this.visibility;
    if (reader.kind !== "session" || !Array.isArray(fileIds) || !this.visibility.anyMarked) return;
    const carried = fileIds.flatMap((id) => (typeof id === "string" ? this.find(id) ?? [] : []))
      .map((file) => carriedBy(chatsOfFile(initDb(), file)));
    const boards = [...new Set(carried.flatMap((one) => one.boards))].filter((board) => this.visibility.canReadBoard(board));
    const notes = [...new Set(carried.flatMap((one) => one.notes))].filter((note) => this.visibility.canReadNote(note));
    if (boards.length + notes.length === 0) return;
    recordMarks(initDb(), reader.sessionId, boards);
    recordNoteMarks(initDb(), reader.sessionId, notes);
    inheritMarks(initDb(), reader.sessionId, to);
  }

  /** Whether the reader is a session that has read a note, so that what it stores may be the note's words (FR-032). */
  get storesNoteWords(): boolean {
    const { reader } = this.visibility;
    return reader.kind === "session" && this.visibility.noteMarked && notesHandedOn(initDb(), reader.sessionId).length > 0;
  }

  /**
   * The reader is about to store a new file, in the folder of the chat `into` where one is named. A session that has read a
   * note stores only where it could put a file: in its own chat, or one it may message, named by that chat's exact id. That
   * chat takes its note marks, and the file is one of the session's own chat, so that it is closed as that is even where no
   * other chat ever holds it. False, with nothing marked, where it may not store there: the caller then writes nothing.
   */
  storing(fileId: string, into: string | null): boolean {
    const { reader } = this.visibility;
    if (reader.kind !== "session" || !this.storesNoteWords) return true;
    if (into) {
      const target = getSession(into);
      if (!target || !mayPutFileInto(this.visibility, target)) return false;
      inheritNoteMarks(initDb(), reader.sessionId, into);
    }
    recordFileStored(initDb(), fileId, reader.sessionId);
    return true;
  }

  /** Whether a path on this machine may be read, by its name and by where it leads. One outside the store is not judged here. */
  canReadPath(target: string): boolean {
    if (!this.someClosed) return true;
    return [...new Set([path.resolve(target), leadsTo(target)])].every((one) => this.readsOneOf(chatsOfPath(initDb(), one)));
  }
}

/** Where a path leads. With nothing there its name decides, so a guess in a closed chat's folder learns nothing. */
function leadsTo(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * The private boards and the notes a file in these chats carries: none when it is also in an open chat. A scheduler run's
 * session or a member's own chat is never that one: it may carry nothing, and is closed all the same.
 */
function carriedBy(chats: readonly string[]): { boards: string[]; notes: string[] } {
  const carried = chats.map((id) => {
    const content = { sessions: [getSession(id) ?? { id }] };
    return { id, boards: privateBoardsCarried(initDb(), content), notes: notesCarried(initDb(), content) };
  });
  const isOpen = carried.some(({ id, boards, notes }) => boards.length + notes.length === 0 && closedOwnerOf(initDb(), id) === undefined);
  return isOpen ? { boards: [], notes: [] } : { boards: carried.flatMap((one) => one.boards), notes: carried.flatMap((one) => one.notes) };
}

/** The routes that read a file by its path in the instance. */
const PATH_READS = ["/api/files/read", "/api/knowledge/read"];

function chatsOfRead({ pathname, url }: ParsedRoute): string[] {
  if (PATH_READS.includes(pathname)) return chatsOfPath(initDb(), leadsTo(path.resolve(HUNDREDFOLD_HOME, (url.searchParams.get("path") ?? "").trim())));
  const id = (matchRoute("/api/files/:id", pathname) ?? matchRoute("/api/files/:id/meta", pathname))?.id;
  const file = id ? getFile(id) : undefined;
  return file ? chatsOfFile(initDb(), file) : [];
}

/**
 * The chats whose private or note content a read of a stored file hands over, so that a session given it is marked as if it had
 * read the chat (gateway/private-mark-recorder.ts). None when one of them is open.
 */
export function chatsBehindFile(route: ParsedRoute): string[] {
  if (!["GET", "HEAD"].includes(route.method) || !(route.pathname.startsWith("/api/files/") || PATH_READS.includes(route.pathname))) return [];
  const chats = chatsOfRead(route);
  const { boards, notes } = carriedBy(chats);
  return boards.length + notes.length > 0 ? chats : [];
}
