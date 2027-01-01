import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { recordWriters } from "../calendar/privacy/people-writes.js";
import { behindSession } from "../calendar/privacy/session-people.js";
import { FileAccess } from "../calendar/privacy/file-access.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { initDb } from "../shared/db.js";
import { getSession } from "../sessions/registry.js";
import { orgRegistry } from "./org-registry.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import { sessionRemoteTarget } from "../sessions/session-account.js";
import { remoteScopeFor } from "../sessions/session-cwd.js";
import { engineSupportsRemote } from "../shared/models.js";
import { expandPath, readLocalFileForIngestion, vetLocalFileForIngestion } from "../shared/file-read-policy.js";
import { hasNulByte } from "../shared/binary-content.js";
import { hasControlBytes } from "../shared/sanitize.js";
import { redactText } from "../shared/redact.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { probeRemoteSessionFiles, readRemoteSessionFile, type RemoteFileOp, type RemoteFileResult } from "../engines/remote-file-read.js";
import { resolveKnowledgeFile } from "../notes/store.js";
import { handleSessionAttachment, isBinaryMime, isManagedFileReadable, MAX_READ_SIZE, mimeFromFilename } from "./files.js";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "../mcp/identity.js";
import type { CallerIdentity } from "./session-comm-guards.js";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { ApiContext } from "./api.js";
import { behindRequestOf, noteBehindRequest } from "./starter.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";

/**
 * GET /api/sessions/:id/files/read?path=  — preview one file a session named.
 * GET /api/sessions/:id/files/raw?path=   — the bytes of one image, for <img>.
 * GET /api/sessions/:id/files/probe?path=…&path=… — which of those paths read
 * would serve, so the dashboard only links files that open. No contents.
 * GET /api/files/probe?path=…             — the same for a link with no session
 * behind it, which can only name the instance's own knowledge/, docs/, files/
 * and uploads/.
 *
 * Chat file links name paths as the AGENT saw them: absolute, `~/`, or relative
 * to its working directory, on whichever host the session runs. The managed
 * readers (`/api/files/read`, `/api/knowledge/read`) only know the instance's
 * own roots, so every other path used to open an error. This route resolves the
 * path where the session lives: on the gateway for a local employee (relative
 * to HUNDREDFOLD_HOME, its cwd), and over ssh on the build host for a remote one
 * (relative to its `remoteCwd`; see engines/remote-file-read.ts).
 *
 * Operator only. A capability-bound session is refused, so this is never a way
 * for an agent to read gateway files it could not otherwise reach; the operator
 * already holds a terminal on both hosts. The standing file-read policy still
 * applies on top (secrets, credentials, keys, session configs), on the host
 * that holds the file.
 */

/** Largest image the raw route serves. Screenshots are the usual case. */
export const MAX_RAW_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
/** Most paths one probe may name, and their combined length: a remote host takes them as argv. */
export const MAX_PROBE_PATHS = 50;
const MAX_PROBE_LENGTH = 16 * 1024;

/** Image types a browser renders without running anything. SVG is
 *  deliberately absent: it is a document that can carry script. */
const RAW_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

type HostRead = (op: RemoteFileOp, maxBytes: number) => Promise<RemoteFileResult>;

/** A local session's path as the gateway's filesystem knows it. */
function localTarget(requested: string): string {
  const expanded = expandPath(requested);
  return path.isAbsolute(expanded) ? expanded : path.resolve(HUNDREDFOLD_HOME, expanded);
}

/** A file in a chat the caller may not read is not there for them, whichever chat's link names it. */
function localHostRead(requested: string, access: FileAccess): HostRead {
  const target = localTarget(requested);
  const read = localPolicyRead(target);
  const missing: RemoteFileResult = { ok: false, status: 404, error: `file not found: ${target}` };
  return async (op, maxBytes) => {
    if (!access.canReadPath(target)) return missing;
    const opened = await read(op, maxBytes);
    return !opened.ok || access.canReadPath(opened.realPath) ? opened : missing;
  };
}

function localPolicyRead(target: string): HostRead {
  return async (op, maxBytes) => {
    const opts = { hundredfoldHome: HUNDREDFOLD_HOME };
    if (op === "vet") return vetLocalFileForIngestion(target, maxBytes, opts);
    const read = readLocalFileForIngestion(target, maxBytes, opts);
    return read.ok ? { ok: true, realPath: read.realPath, size: read.buffer.length, buffer: read.buffer } : read;
  };
}

type RemoteSession = Omit<Parameters<typeof probeRemoteSessionFiles>[0], "requestedPaths">;

/** The host a session's paths are read on (null: the gateway itself), or the reason it cannot be read at all. */
function hostFor(sessionId: string, context: ApiContext): { remote: RemoteSession | null } | { status: number; error: string } {
  const session = getSession(sessionId);
  if (!session) return { status: 404, error: "Session not found" };
  // The host comes from the employee's CURRENT config, not from where this
  // session last ran: an employee moved between hosts reads old links from the
  // new one. Sessions record no host of their own to prefer.
  const employee = session.employee ? orgRegistry(context.getConfig()).get(session.employee) : undefined;
  // A scoped session runs in its department's stage directory, so relative links resolve there.
  const target = sessionRemoteTarget(employee, remoteScopeFor(context.getConfig().remote, session), session);
  if (!isRemoteTarget(target)) return { remote: null };
  if (!engineSupportsRemote(session.engine)) {
    return { status: 409, error: `${session.engine} sessions do not run on ${target.remoteHost}` };
  }
  return { remote: { target, sessionId, engine: session.engine } };
}

/** Where to read for this session, or the reason it cannot be read at all. */
function hostReadFor(sessionId: string, requested: string, context: ApiContext, access: FileAccess): { read: HostRead; host?: string } | { status: number; error: string } {
  const where = hostFor(sessionId, context);
  if ("error" in where) return where;
  const { remote } = where;
  if (!remote) return { read: localHostRead(requested, access) };
  return {
    host: remote.target.remoteHost,
    read: (op, maxBytes) => readRemoteSessionFile({ ...remote, requestedPath: requested, op, maxBytes }),
  };
}

function requestedPathError(requested: string | null): string | null {
  if (!requested) return "path query parameter is required";
  if (requested.length > MAX_PATH_LENGTH) return "path is too long";
  if (hasControlBytes(requested)) return "path contains control bytes";
  return null;
}

/** The MIME a file's extension cannot vouch for: `.py`, `.sh`, `.log`,
 *  `Dockerfile` and every other name outside the table. Its content decides. */
const UNKNOWN_MIME = "application/octet-stream";

async function previewJson(read: HostRead, requested: string, host: string | undefined): Promise<{ status: number; body: unknown }> {
  const vetted = await read("vet", Number.MAX_SAFE_INTEGER);
  if (!vetted.ok) return { status: vetted.status, body: { error: vetted.error } };
  const mime = mimeFromFilename(vetted.realPath);
  const base = { path: requested, resolvedPath: vetted.realPath, ...(host ? { host } : {}), mime, size: vetted.size };
  if (isBinaryMime(mime) && mime !== UNKNOWN_MIME) {
    const previewable = RAW_IMAGE_MIMES.has(mime) && vetted.size <= MAX_RAW_IMAGE_SIZE;
    return { status: 200, body: { ...base, tooLarge: false, binary: true, previewable } };
  }
  if (vetted.size > MAX_READ_SIZE) return { status: 200, body: { ...base, tooLarge: true, binary: false } };
  const opened = await read("read", MAX_READ_SIZE);
  if (!opened.ok) return { status: opened.status, body: { error: opened.error } };
  return { status: 200, body: textPreview(base, opened.buffer ?? Buffer.alloc(0)) };
}

/** A file small enough to show: binary if it has a NUL byte up front, else
 *  text — redacted like every other text read the gateway serves (files.ts),
 *  since an agent's log or script can carry a token it printed. */
function textPreview(base: { mime: string; size: number }, buffer: Buffer): Record<string, unknown> {
  const shown = { ...base, size: buffer.length, tooLarge: false };
  if (hasNulByte(buffer)) return { ...shown, binary: true, previewable: false };
  const mime = base.mime === UNKNOWN_MIME ? "text/plain" : base.mime;
  return { ...shown, mime, binary: false, content: redactText(buffer.toString("utf-8")) };
}

async function sendRawImage(res: ServerResponse, read: HostRead): Promise<void> {
  // Judge the type before moving any bytes: a 415 should not cost a 20MB
  // transfer (base64 over ssh for a remote host). The read re-checks it on the
  // file it actually opened, in case the name was swapped in between.
  const vetted = await read("vet", Number.MAX_SAFE_INTEGER);
  if (!vetted.ok) return json(res, { error: vetted.error }, vetted.status);
  if (!RAW_IMAGE_MIMES.has(mimeFromFilename(vetted.realPath))) return json(res, { error: "Only PNG, JPEG, GIF and WebP images are served raw" }, 415);
  const opened = await read("read", MAX_RAW_IMAGE_SIZE);
  if (!opened.ok) return json(res, { error: opened.error }, opened.status);
  const mime = mimeFromFilename(opened.realPath);
  if (!RAW_IMAGE_MIMES.has(mime)) return json(res, { error: "Only PNG, JPEG, GIF and WebP images are served raw" }, 415);
  const buffer = opened.buffer ?? Buffer.alloc(0);
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": buffer.length,
    "Content-Disposition": "inline",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.end(buffer);
}

/** Answers with the refusal for anyone but the operator. */
function refuseNonOperator(res: ServerResponse, caller: CallerIdentity): boolean {
  if (caller.kind === "operator") return false;
  const error = caller.kind === "session"
    ? "session file read is operator-only; capability-bound sessions cannot read files through the gateway"
    : UNIDENTIFIED_TOOL_CALL_ERROR;
  json(res, { error }, 403);
  return true;
}

function isLocalFileReadable(access: FileAccess, requested: string): boolean {
  const target = localTarget(requested);
  if (!access.canReadPath(target)) return false;
  try {
    // Stat first: opening a FIFO to vet it would block the gateway.
    if (!fs.statSync(target).isFile()) return false;
  } catch {
    return false;
  }
  return vetLocalFileForIngestion(target, Number.MAX_SAFE_INTEGER, { hundredfoldHome: HUNDREDFOLD_HOME }).ok;
}

/** A path with no session behind it: only what the knowledge and managed-file readers would serve. */
function isInstanceFileReadable(access: FileAccess, requested: string): boolean {
  if (!access.canReadPath(path.resolve(HUNDREDFOLD_HOME, requested))) return false;
  const root = requested.split("/")[0];
  if (root === "knowledge" || root === "docs") return resolveKnowledgeFile(requested, HUNDREDFOLD_HOME).ok;
  return (root === "files" || root === "uploads") && isManagedFileReadable(access, requested);
}

/** `readable[i]` for `paths[i]`, or why none of them can be judged. */
async function probePaths(sessionId: string | null, paths: string[], context: ApiContext, access: FileAccess): Promise<boolean[] | { status: number; error: string }> {
  if (sessionId === null) return paths.map((one) => isInstanceFileReadable(access, one));
  const where = hostFor(sessionId, context);
  // A session that is gone, or whose engine cannot run on its host, can open nothing. Answered
  // rather than refused: the dashboard takes a 404 to mean the gateway has no probe.
  if ("error" in where) return paths.map(() => false);
  if (!where.remote) return paths.map((one) => isLocalFileReadable(access, one));
  const probed = await probeRemoteSessionFiles({ ...where.remote, requestedPaths: paths });
  return probed.ok ? probed.readable : probed;
}

export interface SessionFileProbeRequest {
  /** Null for a link with no session behind it. */
  sessionId: string | null;
  url: URL;
  caller: CallerIdentity;
  /** What the caller may read. */
  seen: () => Visibility;
}

export async function handleSessionFileProbe(
  res: ServerResponse,
  { sessionId, url, caller, seen }: SessionFileProbeRequest,
  context: ApiContext,
): Promise<void> {
  if (refuseNonOperator(res, caller)) return;
  const paths = url.searchParams.getAll("path");
  if (paths.length === 0) return badRequest(res, "path query parameter is required");
  if (paths.length > MAX_PROBE_PATHS || paths.join("").length > MAX_PROBE_LENGTH) return badRequest(res, "too many paths for one probe");
  const askable = paths.filter((one) => !requestedPathError(one));
  const answers = askable.length ? await probePaths(sessionId, askable, context, new FileAccess(seen())) : [];
  if (!Array.isArray(answers)) return json(res, { error: answers.error }, answers.status);
  const readable = new Set(askable.filter((_, index) => answers[index]));
  json(res, { reachable: Object.fromEntries(paths.map((one) => [one, readable.has(one)])) });
}

export interface SessionFileReadRequest {
  sessionId: string;
  mode: "read" | "raw";
  url: URL;
  /** Resolved by api.ts the way every operator UI route is, so a same-origin
   *  browser on an instance without auth counts as the operator. */
  caller: CallerIdentity;
  /** What the caller may read. */
  seen: () => Visibility;
}

export async function handleSessionFileRead(
  res: ServerResponse,
  { sessionId, mode, url, caller, seen }: SessionFileReadRequest,
  context: ApiContext,
): Promise<void> {
  if (refuseNonOperator(res, caller)) return;
  const requested = url.searchParams.get("path");
  const shapeError = requestedPathError(requested);
  if (shapeError) return badRequest(res, shapeError);
  const where = hostReadFor(sessionId, requested!, context, new FileAccess(seen()));
  if ("error" in where) return where.status === 404 ? notFound(res) : json(res, { error: where.error }, where.status);
  if (mode === "raw") return sendRawImage(res, where.read);
  const preview = await previewJson(where.read, requested!, where.host);
  json(res, preview.body, preview.status);
}

/** Who asks for a file, and what they may read. */
export interface FileCaller {
  caller: () => CallerIdentity;
  seen: () => Visibility;
}

/**
 * The per-session file routes, in one place so api.ts carries a single line:
 *
 * POST /api/sessions/:id/attachments — a running agent pushes a file or image
 * into the chat. Multipart (file + optional text/caption) or JSON
 * ({path|content|url, filename?, text?}); stored under uploads/<date>/<sessionId>/
 * and surfaced as an assistant message with rendered media. Only the path/URL
 * reaches the UI, never raw bytes in the prompt.
 *
 * GET /api/sessions/:id/files/{read,raw}?path= — see {@link handleSessionFileRead}.
 * GET /api/sessions/:id/files/probe and /api/files/probe — see {@link handleSessionFileProbe}.
 *
 * Returns true when the request was one of these.
 */
export async function handleSessionFileRoutes(
  req: HttpRequest,
  res: ServerResponse,
  { method, pathname, url }: ParsedRoute,
  who: FileCaller,
  context: ApiContext,
): Promise<boolean> {
  const attachment = matchRoute("/api/sessions/:id/attachments", pathname);
  if (method === "POST" && attachment) {
    if (!getSession(attachment.id)) notFound(res);
    else {
      // What is pushed into a chat is written into it: whoever pushed it is behind it from now on (call C85).
      const by = who.caller();
      recordWriters(
        initDb(), attachment.id,
        by.kind === "session" ? behindSession(initDb(), by.callerId) : behindRequestOf(req, context),
        by.kind === "session" ? peopleBehindChat(initDb(), by.callerId) : noteBehindRequest(req, context),
      );
      await handleSessionAttachment(req, res, attachment.id, context, who.seen, by);
    }
    return true;
  }
  return method === "GET" && handleSessionFileGet(res, { pathname, url }, who, context);
}

/** The GET half of {@link handleSessionFileRoutes}: the two probes, then read and raw. */
async function handleSessionFileGet(
  res: ServerResponse,
  { pathname, url }: Pick<ParsedRoute, "pathname" | "url">,
  { caller, seen }: FileCaller,
  context: ApiContext,
): Promise<boolean> {
  if (pathname === "/api/files/probe") {
    await handleSessionFileProbe(res, { sessionId: null, url, caller: caller(), seen }, context);
    return true;
  }
  const read = matchRoute("/api/sessions/:id/files/:mode", pathname);
  if (read?.mode === "probe") {
    await handleSessionFileProbe(res, { sessionId: read.id, url, caller: caller(), seen }, context);
    return true;
  }
  if (read?.mode !== "read" && read?.mode !== "raw") return false;
  await handleSessionFileRead(res, { sessionId: read.id, mode: read.mode, url, caller: caller(), seen }, context);
  return true;
}
