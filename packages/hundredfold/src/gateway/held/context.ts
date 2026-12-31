import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { Viewer } from "../../accounts/member-serialise.js";
import { behindSession, type Behind, type NoteBehind } from "../../calendar/privacy/session-people.js";
import { peopleBehindChat } from "../../notes/human/chat-people.js";
import type { Starter } from "../../calendar/privacy/personal-employees.js";
import type { HeldRecord } from "../../sessions/held/held-sessions.js";
import type { Session } from "../../shared/types.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import type { ApiContext } from "../api.js";
import type { ParsedRoute } from "../route-helpers.js";

/**
 * What a request from a held session is answered with (call C93): the session as the gateway has it on record, the member it
 * is held for, and the one way it writes, as that member through the employee. Nothing here comes from the request but the
 * path and the body: who it is and what it may do are read from the gateway's own rows each time.
 */
export interface HeldContext {
  req: IncomingMessage;
  res: ServerResponse;
  route: ParsedRoute;
  params: Record<string, string>;
  context: ApiContext;
  db: DatabaseType;
  /** The held session that is asking, as the registry has it. */
  session: Session;
  hold: HeldRecord;
  /** The member it is held for: `user:<id>`, and the id. */
  person: string;
  userId: string;
  /** The employee it is: the only name its writes are shown under. */
  employee: string;
  /** The member's own reading rules, and the serialiser that goes with them. */
  viewer: Viewer;
}

/** Who is behind a start or a write of this session: everybody behind it, which is only its member. */
export function behindOf(held: HeldContext): Behind {
  return behindSession(held.db, held.session.id);
}

/** `behindOf` for notes: everybody behind its chat. */
export function noteBehindOf(held: HeldContext): NoteBehind {
  return peopleBehindChat(held.db, held.session.id);
}

/** Who a start of this session is, as the rules for reaching an employee judge it. */
export function starterOf(held: HeldContext): Starter {
  return { kind: "session", employee: held.employee, sessionId: held.session.id };
}

/** The identity its writes are stored under: the member's, with the session and employee beside it (held/annotation.ts). */
export const actorOfHeld = (held: HeldContext): string => memberIdentity(held.userId);

/** What a held route answers with, other than an answer of its own: the request is the ordinary route's, once judged (`send_to_session`). */
export const HAND_ON = Symbol("held-hand-on");
