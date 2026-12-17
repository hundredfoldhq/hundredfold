import type { IncomingMessage as HttpRequest } from "node:http";
import { requestPerson } from "../accounts/request-account.js";
import { boardMoveRefusal, type BoardMove, type BoardMoveRefusal } from "../calendar/privacy/board-move.js";
import { ownPersonalBoardOf } from "../calendar/privacy/marks.js";
import { personSlots } from "../calendar/privacy/readable.js";
import { slotsOfPerson } from "../calendar/privacy/request-person.js";
import { requesterOf } from "../calendar/privacy/requesters.js";
import { initDb } from "../shared/db.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { orgRegistry } from "./org-registry.js";
import { operatorIsAsking } from "./work-item-department-move-api.js";
import type { WorkItemCaller } from "./work-item-arming.js";
import type { ApiContext } from "./api.js";

/**
 * The board-change rule as a route asks it: who the request moves the Todo for. The operator's own surface is whoever
 * is signed in to it. A session stands for a person only on a turn the operator's own message started, and then for
 * the person it acts for; any other session acts for nobody here, whatever it sends.
 */
function moverSlots(req: HttpRequest, context: ApiContext, caller: WorkItemCaller): string[] {
  const db = initDb();
  if (caller.kind === "operator") {
    return slotsOfPerson(db, requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken));
  }
  const requester = operatorIsAsking(caller) ? requesterOf(db, caller.callerId) : undefined;
  return requester ? personSlots(db, memberIdOf(requester.person)) : [];
}

/** The employees of each department, as the board-change rule asks for them. */
export const employeesOf = (config: HundredfoldConfig) => (department: string): string[] =>
  [...orgRegistry(config).values()].filter((employee) => employee.department === department).map((employee) => employee.name);

/**
 * A person's own employee tells a colleague about a Todo of its person's board in words; it does not move the thing itself
 * (call C84, rule 4): not the Todo, and not its parent, off the personal board by any route, whoever asks it to and whatever
 * it confirms. Every other move is judged as it always was.
 */
function ownBoardLeftRefusal(caller: WorkItemCaller, move: BoardMove): BoardMoveRefusal | undefined {
  if (caller.kind !== "session" || move.from === null || move.from === move.to) return undefined;
  if (ownPersonalBoardOf(initDb(), caller.callerId) !== move.from) return undefined;
  return {
    status: 409,
    body: { error: "A personal employee does not move a Todo off its person's board; tell a colleague about it in words instead", code: "personal_board" },
  };
}

export function todoBoardMoveRefusal(
  req: HttpRequest,
  context: ApiContext,
  caller: WorkItemCaller,
  move: BoardMove,
  confirmed: boolean,
): BoardMoveRefusal | undefined {
  const own = ownBoardLeftRefusal(caller, move);
  if (own) return own;
  return boardMoveRefusal(initDb(), move, {
    slots: moverSlots(req, context, caller),
    confirmed,
    employeesIn: employeesOf(context.getConfig()),
  });
}
