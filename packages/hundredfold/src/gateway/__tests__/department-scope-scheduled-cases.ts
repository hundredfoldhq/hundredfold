import { randomUUID } from "node:crypto";
import { deleteSession } from "../../sessions/registry.js";
import { insertScheduledMessage } from "../../sessions/scheduled-messages.js";
import { sessionOf } from "./department-scope-harness.js";
import type { CaseBuilder, Fx, Req } from "./department-scope-matrix-cases.js";

/** The send-later rows of the scoped-caller table. */

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const UNKNOWN_ROW = "smsg_000000000000";

/** A per-session row: a session outside D is refused as one that does not exist. */
const onSession = (method: string, allowStatus: number, body?: () => unknown): CaseBuilder => (fx) => {
  const unknown = randomUUID();
  const at = (id: string): Req => [method, `/api/sessions/${id}/scheduled-messages`, body?.()];
  return { allow: at(fx.peer.id), allowStatus, refuse: { kind: "unknown", req: at(fx.coo.id), like: at(unknown), ids: [fx.coo.id, unknown] } };
};

/** A per-row case: the caller's own send is reachable; another sender's reads as an unknown id. */
const onRow = (method: string, suffix: string, allowStatus: number | "open", body?: unknown, target?: (fx: Fx) => Promise<string>): CaseBuilder => async (fx) => {
  const mine = insertScheduledMessage({ targetSessionId: target ? await target(fx) : fx.peer.id, sender: { kind: "session", sessionId: fx.self.id }, message: "mine", sendAt: inAnHour() });
  const theirs = insertScheduledMessage({ targetSessionId: fx.peer.id, sender: { kind: "session", sessionId: fx.coo.id }, message: "theirs", sendAt: inAnHour() });
  const at = (id: string): Req => [method, `/api/scheduled-messages/${id}${suffix}`, body];
  return { allow: at(mine.id), allowStatus, refuse: { kind: "unknown", req: at(theirs.id), like: at(UNKNOWN_ROW), ids: [theirs.id, UNKNOWN_ROW] } };
};

/** A target that is gone, so a send-now that gets past the gate settles without asking the gateway's own port. */
const goneTarget = async (): Promise<string> => {
  const gone = await sessionOf(null);
  deleteSession(gone.id);
  return gone.id;
};

export const SCHEDULED_CASES: Record<string, CaseBuilder> = {
  "POST /api/sessions/:id/scheduled-messages": onSession("POST", 201, () => ({ message: "later", sendAt: inAnHour() })),
  "GET /api/sessions/:id/scheduled-messages": onSession("GET", 200),
  "PATCH /api/scheduled-messages/:id": onRow("PATCH", "", 200, { message: "edited" }),
  "DELETE /api/scheduled-messages/:id": onRow("DELETE", "", 200),
  "POST /api/scheduled-messages/:id/send": onRow("POST", "/send", "open", undefined, goneTarget),
};
