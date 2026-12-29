import { BLOCK_KIND_ERROR, parseBlockKind, type BlockKind } from "../work-items/blocks.js";
import { BLOCKED_NOTE_RETIRED } from "../work-items/blocker-comment.js";
import {
  UNBLOCK_HINT_ERROR,
  parkRefusal,
  parseParkedUntil,
  parseUnblockHint,
  type TodoStopCause,
} from "../work-items/stop-cause.js";

/**
 * The status route's body fields, read once and validated together.
 *
 * They are the parts of `POST|PUT /api/work-items/:id/status` that say HOW a
 * move was meant rather than where it goes: the reason, the kind of block, and
 * the authority flags. The route keeps the lifecycle decisions; this keeps
 * the reading of them out of a handler already long enough to hide one.
 */

export interface StatusUpdateFields {
  /** Trimmed; empty when absent. */
  note: string;
  blockKind: BlockKind | undefined;
  /** Undefined when the move names neither a park nor a hint. */
  stopCause: TodoStopCause | undefined;
  asOperator: boolean;
  cascade: boolean;
  /** Take back the close the Todo stands on; `status` names where it came from. */
  undoClose: boolean;
}

export type StatusUpdateFieldsResult =
  | ({ ok: true } & StatusUpdateFields)
  | { ok: false; status: number; error: string };

type Refusal = { ok: false; status: number; error: string };

function refuse(status: number, error: string): Refusal {
  return { ok: false, status, error };
}

/** Why a close cannot be taken back by this move. Leaving done is the operator's, whichever way it leaves. */
function undoCloseRefusal(target: string, operatorLane: boolean): Refusal | undefined {
  if (target === "done" || target === "cancelled") return refuse(400, "undoClose puts a done Todo back in the open status it was closed from");
  return operatorLane ? undefined : refuse(403, "undoing a Todo's close is an operator-surface decision");
}

/** `asOperator`, `cascade`, `undoClose` — who a move is recorded as, how far it
 *  reaches, and whether it takes a close back. Their authority is the route's to
 *  grant, but the shape and the rules that make one meaningless are checked here. */
function parseAuthorityFlags(
  body: Record<string, unknown>,
  target: string,
  operatorLane: boolean,
): Pick<StatusUpdateFields, "asOperator" | "cascade" | "undoClose"> | Refusal {
  for (const key of ["asOperator", "cascade", "undoClose"] as const) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") return refuse(400, `${key} must be a boolean`);
  }
  const cascade = body.cascade === true;
  if (cascade && target !== "done") {
    return refuse(400, "cascade closes a Todo's open descendants and applies to a done update only");
  }
  // A cascade closes work its caller never looked at, so it rides on the human
  // surface — the same authority archive's cascade-cancel asks for. Refused
  // outright rather than dropped, because dropping it would report success for
  // children that are still open. `asOperator` does not reach it either: the
  // coordinator closes the one Todo it was asked about, while a cascade decides
  // a whole subtree it has not looked at, so the subtree stays with the human.
  if (cascade && !operatorLane) {
    return refuse(403, "closing a Todo's open descendants with it is an operator-surface decision");
  }
  const undoClose = body.undoClose === true;
  return (undoClose ? undoCloseRefusal(target, operatorLane) : undefined) ?? { asOperator: body.asOperator === true, cascade, undoClose };
}

/** The park, if the move can hold one. A park only survives a move that stops
 *  the Todo: everywhere else transition() deletes it with the write,
 *  so it is refused rather than reported as a park that is gone before the
 *  response is sent. Any kind of block stops the Todo, `dependency` included. */
function parsePark(body: Record<string, unknown>, target: string): string | undefined | Refusal {
  const refused = parkRefusal(body.parkedUntil, target);
  return refused ? refuse(400, refused) : parseParkedUntil(body.parkedUntil) ?? undefined;
}

/** The stop's cause: when a clock-wait ends, or what has to happen
 *  and who has to do it. Optional; validated here so the route and the MCP tool
 *  refuse the same malformed shapes. */
function parseStopCause(
  body: Record<string, unknown>,
  target: string,
): { stopCause: TodoStopCause | undefined } | Refusal {
  const unblockHint = parseUnblockHint(body.unblockHint);
  if (unblockHint === null) return refuse(400, UNBLOCK_HINT_ERROR);
  const parkedUntil = parsePark(body, target);
  if (typeof parkedUntil === "object") return parkedUntil;
  if (!unblockHint && !parkedUntil) return { stopCause: undefined };
  return { stopCause: { ...(parkedUntil ? { parkedUntil } : {}), ...(unblockHint ? { unblockHint } : {}) } };
}

export function parseStatusUpdateFields(
  body: Record<string, unknown>,
  target: string,
  operatorLane: boolean,
): StatusUpdateFieldsResult {
  const note = typeof body.note === "string" ? body.note.trim() : "";
  // The blocker is a comment posted before the move, so a note on a move to
  // blocked has nowhere to land; refused rather than dropped, for both lanes.
  if (target === "blocked" && note) return refuse(400, BLOCKED_NOTE_RETIRED);
  // The kind decides where a block lands, so an unknown one refuses rather than falling back to a default nobody meant.
  const blockKind = parseBlockKind(body.blockKind);
  if (blockKind === null) return refuse(400, BLOCK_KIND_ERROR);
  const cause = parseStopCause(body, target);
  if ("ok" in cause) return cause;
  const flags = parseAuthorityFlags(body, target, operatorLane);
  if ("ok" in flags) return flags;
  return { ok: true, note, blockKind, ...cause, ...flags };
}
