import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expandPath, readLocalFileForIngestion } from "./file-read-policy.js";
import { resolveHundredfoldHome } from "./home.js";
import { logger } from "./logger.js";
import { withoutControls } from "./plain-prompt.js";
import { isLinkedInFarm } from "./remote-farm.js";
import type { EngineResult } from "./types.js";

/**
 * Chat attachments for a session that runs on another host.
 *
 * An attachment arrives as a path on the GATEWAY's disk, and the prompt names
 * it verbatim, so on another machine it names nothing. What a remote session
 * does see is its staged home: a symlink farm over the sshfs mount of the
 * gateway's home (see FARM_SCRIPT and shared/remote-farm.ts), minus
 * `gateway.json` and `tmp/`, and minus the SQLite databases and `backups/`
 * inside `sessions/` and `workflows/`. So a file under the gateway home is the
 * same bytes at `<session home>/<same relative path>`, and that is the path the
 * remote model is given.
 *
 * Some files are not reachable that way and are COPIED into
 * `uploads/<date>/<session>/` first (the farm links `uploads/`, and the gateway's
 * upload sweep ages the copies out like any other upload):
 *  - files in `tmp/`, where the connectors (Telegram, Discord) download media,
 *    because `tmp/` is deliberately a real per-session directory on the remote;
 *  - the entries of `sessions/` and `workflows/` the farm leaves out (database
 *    files, their sidecars, `backups/`), which must never be opened through the
 *    mount;
 *  - files elsewhere on the gateway host, which the mount cannot reach at all.
 *
 * The file-read policy gates only the COPY. A file under a linked entry is
 * already openable by the remote at that path (the farm links `secrets/`,
 * `config.yaml*` and the rest for every session), so refusing it would hide
 * nothing and only drop the operator's message, while a local employee is given
 * the same file. A copy is NEW exposure, so it is read through the canonical
 * ingestion reader (lexical and real name judged, one O_NOFOLLOW descriptor,
 * inode check, size cap): a file the policy refuses is never copied.
 */

/** Where a copy made today for `sessionId` lands, relative to the gateway home.
 *  The same `uploads/<YYYY-MM-DD>/<session>/` layout a web upload gets, so the
 *  gateway's existing age sweep of date buckets removes the copies too. File
 *  names carry a content digest, so they cannot clash with a real upload. */
export function remoteAttachmentsDir(sessionId: string, now: Date = new Date()): string {
  return path.join("uploads", now.toISOString().slice(0, 10), segmentSafe(sessionId));
}

export interface RemoteAttachmentOpts {
  /** The remote session's staged home, as that host names it (a posix path). */
  sessionHome: string;
  /** The Hundredfold session id, which scopes any copies made. */
  sessionId: string;
  /** The gateway's instance home. Defaults to the running one. */
  gatewayHome?: string;
}

/** Not `sanitizeSessionId` / `uploadDir` (gateway/files.ts): shared/ cannot import
 *  the gateway layer, and a session id is a uuid, for which both agree. */
function segmentSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_") || "_";
}

function inside(candidate: string, root: string): string | undefined {
  const rel = path.relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return rel;
}

function toSessionHome(sessionHome: string, rel: string): string {
  return path.posix.join(sessionHome, ...rel.split(path.sep));
}

/** The most a copy will hold in memory and write. Copies are read whole on the
 *  gateway process, so this bounds the work; a linked file is never read here. */
export const REMOTE_COPY_MAX_BYTES = 25 * 1024 * 1024;

/** A file that is not to be copied. `shown` is the reason as it may be quoted off this machine; any other error can
 *  quote a path on the gateway. */
class CopyRefused extends Error {
  constructor(reason: string, readonly shown = reason) {
    super(reason);
  }
}

/** Create `uploads/<date>/<session>` under `home` one segment at a time and
 *  return it. `uploads/` and everything under it are writable by every remote
 *  session (the farm links it over a read-write mount), so the date and session
 *  segments must be real directories, never a planted link that would carry the
 *  write somewhere else; `uploads/` itself is the operator's to place. Throws
 *  if the directory does not resolve to exactly where it should. */
function copyDirectory(home: string, relDir: string): string {
  const [root, ...below] = relDir.split(path.sep);
  const uploads = path.join(home, root!);
  fs.mkdirSync(uploads, { recursive: true });
  let dir = uploads;
  for (const segment of below) {
    dir = path.join(dir, segment);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`"${relDir}" is not a plain directory`);
  }
  assertCopyDirectory(dir, path.join(fs.realpathSync.native(uploads), ...below));
  return dir;
}

function assertCopyDirectory(dir: string, expected: string): void {
  if (fs.realpathSync.native(dir) !== expected) throw new Error(`"${dir}" does not resolve inside uploads/`);
}

/** Copy `requested` under the gateway home's linked `uploads/` and return its
 *  path relative to the home. Content-addressed, so a repeat rewrites the same
 *  bytes under the same name, never a clash. Throws the reason if the
 *  ingestion reader refuses it or the destination has been tampered with.
 *
 *  Every input to the destination name is predictable, so a remote session can
 *  plant a link at it ahead of time. The part file is therefore created with
 *  O_EXCL under an unguessable name (O_CREAT|O_EXCL never follows a link), and
 *  renamed over the destination, which replaces a planted link rather than
 *  writing through it. */
function copyIntoUploads(requested: string, home: string, sessionId: string): string {
  const read = readLocalFileForIngestion(requested, REMOTE_COPY_MAX_BYTES, { hundredfoldHome: home });
  if (!read.ok) throw new CopyRefused(read.error, shownRefusal(read.status, read.error));
  const digest = crypto.createHash("sha256").update(read.buffer).digest("hex").slice(0, 16);
  const relDir = remoteAttachmentsDir(sessionId);
  const name = `${digest}-${segmentSafe(path.basename(read.realPath))}`;
  const dir = copyDirectory(home, relDir);
  const expected = fs.realpathSync.native(dir);
  const dest = path.join(dir, name);
  const part = `${dest}.${crypto.randomBytes(8).toString("hex")}.part`;
  let created = false;
  try {
    const fd = fs.openSync(part, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, read.buffer);
    } finally {
      fs.closeSync(fd);
    }
    // Narrow the window in which the directory could have been swapped.
    assertCopyDirectory(dir, expected);
    fs.renameSync(part, dest);
    created = false;
  } finally {
    if (created) fs.rmSync(part, { force: true });
  }
  return path.join(relDir, name);
}

/** The gateway-side file `requested` names, canonicalised: it must exist and be
 *  a regular file. Throws the reason otherwise. */
function existingRegularFile(requested: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(path.resolve(expandPath(requested)));
  } catch {
    throw new CopyRefused("it does not exist on the gateway");
  }
  if (!fs.statSync(real).isFile()) throw new CopyRefused("it is not a regular file");
  return real;
}

/** One file of {@link mapAttachmentsForRemote}. Throws the reason alone; the caller names the file. */
function mapForRemote(requested: string, home: string, opts: RemoteAttachmentOpts): string {
  const real = existingRegularFile(requested);
  const rel = inside(real, home);
  const linked = rel !== undefined && isLinkedInFarm(rel.split(path.sep));
  return toSessionHome(opts.sessionHome, linked ? rel : copyIntoUploads(requested, home, opts.sessionId));
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The gateway paths of `attachments`, as the remote session at
 * `opts.sessionHome` can open them. Throws, naming the file, when one is
 * missing, is not a regular file, or (for a copy) is refused by the file-read
 * policy or over {@link REMOTE_COPY_MAX_BYTES}: a turn that references files the
 * model cannot open is worse than one that fails.
 */
export function mapAttachmentsForRemote(attachments: readonly string[], opts: RemoteAttachmentOpts): string[] {
  return mapEach(attachments, new Set(), opts).delivered;
}

/** {@link mapAttachmentsForRemote}, except that a file in `held` that would throw is logged and put in `failed`, with the reason. */
function mapEach(attachments: readonly string[], held: ReadonlySet<string>, opts: RemoteAttachmentOpts): { delivered: string[]; failed: string[] } {
  const home = fs.realpathSync.native(opts.gatewayHome ?? resolveHundredfoldHome());
  const delivered: string[] = [];
  const failed: string[] = [];
  for (const requested of attachments) {
    try {
      delivered.push(mapForRemote(requested, home, opts));
    } catch (err) {
      const name = attachmentDisplayName(requested);
      if (!held.has(requested)) throw new Error(`cannot give "${name}" to the remote session: ${reasonOf(err)}`);
      logger.warn(`Session ${opts.sessionId}: left out "${name}", held from an interrupted message: ${reasonOf(err)}`);
      failed.push(`"${name}" (${err instanceof CopyRefused ? err.shown : "the gateway could not copy it"})`);
    }
  }
  return { delivered, failed };
}

/** What of a turn its attachments touch. `heldAttachments` is as in `EngineRunOpts`. */
export interface AttachmentTurn {
  prompt: string;
  attachments?: string[];
  heldAttachments?: string[];
}

/** The turn as the remote session can run it, and what to tell the operator. */
export interface DeliveredAttachments<T> {
  opts: T;
  notices: string[];
}

/** The turn without the files in `failed`, telling both the agent and the operator which they are. */
export function reportUndelivered<T extends AttachmentTurn>(opts: T, delivered: string[], failed: string[]): DeliveredAttachments<T> {
  const list = failed.join("; ");
  return {
    opts: {
      ...opts,
      attachments: delivered,
      prompt: `${opts.prompt}\n\n[Hundredfold: not every attached file could be delivered to this host. Not readable here: ${list}. Tell the user if you need it.]`,
    },
    notices: [`Could not deliver to the remote host: ${list}. The agent was told it cannot read what is missing.`],
  };
}

/**
 * `opts` with its attachments renamed for the remote session (a copy; `opts` is untouched). The turn's prompt is
 * built from the result. One of the message's own that cannot be given fails the turn, which tells its sender. One
 * held from an earlier message does not: it stays held through a failed turn, so it would fail every later one too.
 */
export function nameRemoteAttachments<T extends AttachmentTurn>(opts: T, sessionHome: string, sessionId: string): DeliveredAttachments<T> {
  if (!opts.attachments?.length) return { opts, notices: [] };
  const { delivered, failed } = mapEach(opts.attachments, new Set(opts.heldAttachments), { sessionHome, sessionId });
  if (failed.length === 0) return { opts: { ...opts, attachments: delivered }, notices: [] };
  return reportUndelivered(opts, delivered, failed);
}

/** `result` with what the turn has to tell the operator added. */
export function withNotices(result: EngineResult, notices: string[]): EngineResult {
  return notices.length ? { ...result, notices: [...(result.notices ?? []), ...notices] } : result;
}

/** The folder of a scoped session's home that holds what was attached to it. Not a
 *  name the gateway home uses, so a farm rebuild of the same home never meets it. */
export const SCOPED_ATTACHMENTS_DIR = "chat-attachments";

/** The most one attachment sent to a scoped session may hold: what a chat upload may. */
export const SCOPED_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/** Room for the digest before the name and a suffix after it, in a 255-byte file name. */
const SCOPED_NAME_MAX = 200;

/** `requested`'s file name as a refusal may quote it: no control characters or line breaks. */
export function attachmentDisplayName(requested: string): string {
  return withoutControls(path.basename(requested)).replace(/[\t\r\n]+/g, " ");
}

/** Why a remote session is not given a file, as it may be told. A policy refusal and the size cap are fixed sentences; any other
 *  error can quote a path on the gateway, so it is not passed on. */
function shownRefusal(status: number, error: string): string {
  if (status === 404) return "it does not exist on the gateway";
  if (status === 413 || (status === 403 && error.startsWith("Refusing "))) return error;
  return "the gateway could not read it";
}

/**
 * The bytes of `requested` for a scoped session, and the name they are filed under
 * there. Read through the ingestion reader, since a scoped session can open nothing
 * of the gateway's. Throws with a reason that names no gateway path: it is shown to
 * the agent as well as the operator.
 */
export function readScopedAttachment(requested: string, gatewayHome: string = resolveHundredfoldHome()): { name: string; content: Buffer } {
  const read = readLocalFileForIngestion(requested, SCOPED_ATTACHMENT_MAX_BYTES, { hundredfoldHome: gatewayHome });
  if (!read.ok) throw new Error(shownRefusal(read.status, read.error));
  const digest = crypto.createHash("sha256").update(read.buffer).digest("hex").slice(0, 16);
  // The end of a long name is kept: it is where the extension is.
  return { name: `${digest}-${segmentSafe(path.basename(read.realPath)).slice(-SCOPED_NAME_MAX)}`, content: read.buffer };
}
