import type { IncomingMessage as HttpRequest } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { requestPerson } from "../accounts/request-account.js";
import type { Starter } from "../calendar/privacy/personal-employees.js";
import { commentWritersNow, UNRECORDED_WRITERS, writersOfPerson, writersOfSession, type TextWriters } from "../notes/human/authors.js";
import { personSlots, type Reader } from "../calendar/privacy/readable.js";
import { NO_ACCOUNT_PERSON, slotsOfPerson } from "../calendar/privacy/request-person.js";
import { requesterOf } from "../calendar/privacy/requesters.js";
import { asNoteBehind, behindRequest, behindSession, joinNoteBehind, UNKNOWN_BEHIND, type Behind, type NoteBehind } from "../calendar/privacy/session-people.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";
import { commentAccountId, commentMarksSession } from "../work-items/comment-meta.js";
import type { WorkItemComment } from "../work-items/comments.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { getSession } from "../sessions/registry.js";
import { isRemoteMcpSession } from "../sessions/remote-mcp-session.js";
import { wireHeader } from "../shared/wire-names.js";
import type { Session } from "../shared/types.js";
import { initDb } from "../shared/db.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import type { ApiContext } from "./api.js";
import { namedSessionOf } from "./named-session.js";

/**
 * Who is behind a start, as a personal employee judges it (spec 013, call C83). One place says it for every route that
 * starts, messages, assigns, tags or answers, so a route reaches a personal employee by the same rule as the next.
 *
 * A person in the app, or the gateway's own token, is `person` under the slots they hold now; a session of an employee is
 * `session`. A session of the remote connector is its person's own door, and counts as them. Nothing here is cached.
 */

/** The person behind a web or tool request that is made by a person and not a session. */
export function starterOfRequest(db: DatabaseType, req: HttpRequest, context: ApiContext): Starter {
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  return { kind: "person", slots: slotsOfPerson(db, person) };
}

/** A session as a start: its employee's, or its person's own when it is the remote connector's. */
export function starterOfSession(db: DatabaseType, session: Pick<Session, "id" | "employee" | "source">): Starter {
  if (isRemoteMcpSession(session)) {
    const requester = requesterOf(db, session.id);
    return { kind: "person", slots: requester ? personSlots(db, memberIdOf(requester.person)) : [] };
  }
  return { kind: "session", employee: session.employee ?? null, sessionId: session.id };
}

/** The caller of a Todo route as a start: a session by its employee, anybody else by the person behind the request. */
export function starterOfCaller(
  db: DatabaseType, req: HttpRequest, context: ApiContext,
  caller: { kind: "operator" } | { kind: "session"; session: Session },
): Starter {
  return caller.kind === "session" ? starterOfSession(db, caller.session) : starterOfRequest(db, req, context);
}

/**
 * Who wrote a comment, as the start a `@mention` of it is. A session that wrote it is that session, whoever's account it
 * carried; a comment written in the app is the account behind its request, and one with no account is the operator's only
 * while nobody has confirmed who the operator is (a person is never made the operator by a browser that says nothing).
 */
export function starterOfComment(db: DatabaseType, comment: WorkItemComment): Starter {
  const session = comment.sessionId ? getSession(comment.sessionId) : undefined;
  if (session) return starterOfSession(db, session);
  const account = commentAccountId(db, comment.id);
  if (account) return { kind: "person", slots: personSlots(db, account) };
  if (comment.authorKind === "operator") return { kind: "person", slots: slotsOfPerson(db, NO_ACCOUNT_PERSON) };
  const member = memberIdOf(comment.author);
  return member ? { kind: "person", slots: personSlots(db, member) } : { kind: "nobody" };
}

/**
 * Who is behind a comment, for `session_people` (call C85): the same person as `starterOfComment`, whom it is judged as when it
 * wakes somebody. A session that wrote it carries everybody behind that session; a comment written in the app, the account
 * behind its request; one with no account is `unknown` (the operator's own door only while nobody is confirmed); a board
 * member, their account; anything else cannot be told, and is `unknown`.
 */
export function behindOfComment(db: DatabaseType, comment: WorkItemComment): Behind {
  const session = comment.sessionId ? getSession(comment.sessionId) : undefined;
  if (session) return behindSession(db, session.id);
  const account = commentAccountId(db, comment.id);
  if (account) return [`user:${account}`];
  if (comment.authorKind === "operator") return UNKNOWN_BEHIND;
  const member = memberIdOf(comment.author);
  return member ? [comment.author] : UNKNOWN_BEHIND;
}

/**
 * `behindOfComment` for notes: whoever wrote its words, as recorded when they were written, which names the gateway's own
 * token where `session_people` cannot. A session that wrote it carries everybody behind it as well.
 */
export function noteBehindOfComment(db: DatabaseType, comment: WorkItemComment): NoteBehind {
  const session = comment.sessionId ? getSession(comment.sessionId) : undefined;
  return joinNoteBehind(commentWritersNow(db, comment), session ? peopleBehindChat(db, session.id) : undefined);
}

/**
 * Who wrote a comment, as the reader whose view decides what it may name (call C78): a session that wrote it reads as that
 * session unless it is the remote connector, which is its person's own door; any other comment reads as the person behind it.
 * The same person as `starterOfComment`, judged for reading and not for reaching.
 */
export function readerOfComment(db: DatabaseType, comment: WorkItemComment): Reader {
  const session = comment.sessionId ? getSession(comment.sessionId) : undefined;
  if (session && !isRemoteMcpSession(session)) return { kind: "session", sessionId: session.id, employee: session.employee ?? null };
  const by = starterOfComment(db, comment);
  return by.kind === "person" ? { kind: "person", slots: by.slots } : { kind: "nobody" };
}

/**
 * Who is behind a web or tool request that is made by a person: their account, the gateway's own token (with everybody behind
 * the session it came with, where it names one), or an unknown.
 */
export function behindRequestOf(req: HttpRequest, context: ApiContext): Behind {
  const behind = behindRequest(requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken));
  const named = namedSessionOf(req.headers, context.gatewayAuthToken);
  return named ? [...new Set([...behind, ...behindSession(initDb(), named)])] as unknown as Behind : behind;
}

/** Who is behind the caller of a route: everybody behind a session that calls, and the person behind a request that is not one. */
export function behindCaller(
  db: DatabaseType, req: HttpRequest, context: ApiContext,
  caller: { kind: "operator" } | { kind: "session"; session: Pick<Session, "id"> },
): Behind {
  return caller.kind === "session" ? behindSession(db, caller.session.id) : behindRequestOf(req, context);
}

/** Who wrote the text a route's caller hands in (notes/human/authors.ts): the person behind the request, or everybody behind the session. */
export function writersOfCaller(
  db: DatabaseType, req: HttpRequest, context: ApiContext,
  caller: { kind: "operator" } | { kind: "session"; session: Pick<Session, "id"> },
): TextWriters {
  return caller.kind === "session" ? writersOfSession(db, caller.session.id) : writersOfRequest(req, context);
}

/** `behindCaller` for notes: what a route's caller starts or feeds is what it writes. */
export function noteBehindCaller(
  db: DatabaseType, req: HttpRequest, context: ApiContext,
  caller: { kind: "operator" } | { kind: "session"; session: Pick<Session, "id"> },
): NoteBehind {
  return asNoteBehind(writersOfCaller(db, req, context, caller));
}

/** `behindRequestOf` for notes. */
export function noteBehindRequest(req: HttpRequest, context: ApiContext): NoteBehind {
  return asNoteBehind(writersOfRequest(req, context));
}

/**
 * The same for a route no session may call: the person behind the request. An agent that calls with the gateway's own token
 * is told to name its session in a header (sessions/context.ts), and is nobody we can name: nothing proves which session it
 * is, so the header only ever takes credit away.
 */
export function writersOfRequest(req: HttpRequest, context: ApiContext): TextWriters {
  if (req.headers[wireHeader("session-id")] !== undefined) return UNRECORDED_WRITERS;
  return writersOfPerson(requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken));
}

/** The session whose private marks go with what a comment wakes (FR-078): the one that wrote it, or the one named beside the gateway's token. */
export function markedWriterOf(db: DatabaseType, comment: WorkItemComment): string | undefined {
  return comment.sessionId ?? commentMarksSession(db, comment.id);
}
