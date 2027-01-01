import { listSessionsByWorkItem } from '../sessions/registry.js';
import { isExecutionAttempt } from './link-role.js';
import { openTodoDetachments } from './todo-detachments.js';
import { dropOccurrenceDispatch } from '../calendar/occurrence-dispatch.js';
import { fillBoardPerson } from './board-person.js';
import { initDb } from '../shared/db.js';
import { clearWorkItemRecovery } from './recovery-rows.js';
import { isChildSettle, recordChildSettle } from './child-settles.js';
import { clearBlockRecord, DEFAULT_BLOCK_KIND, recordBlock, resolveBlock, restateBlockKind, type BlockKind } from './blocks.js';
import { cascadeCloseDescendants } from './cascade.js';
import { closeToUndo, skipToUndo, readCloseRecord, restoreClosed, undoCascade, type CloseRecord } from './undo-close.js';
import { holdLiveSignalsUntilCommit, notifyTodoChanged, notifyTodoCommittedStatus, notifyTodoStatusChange, runAfterCommit } from './live-events.js';
import { withdrawOpenDecisionOfTodo } from '../decisions/todo-hook.js';
import { announceDecision } from '../decisions/announce.js';
import { clearStopCause, writeStopCause, type TodoStopCause } from './stop-cause.js';
import { changedStopCause, restateStopCause } from './stop-cause-restate.js';
export { changedStopCause } from './stop-cause-restate.js';
import { EDGES, illegalEdgeRule } from './transition-edges.js';
import { isMemberIdentity } from './member-identity.js';
import {
  appendWorkItemEvent,
  getWorkItem,
  releaseSelfStartedLinks,
  STICKY_STATUSES,
  type WorkItem,
  type WorkItemEvent,
  type WorkItemStatus,
} from './store.js';

/**
 * Guarded Todo transitions (GRS-021a design §1.2) — THE status write path.
 *
 * With 8 statuses + rounds, scattered `updateStatus` calls would be
 * the split-brain seed all over again. Every status change flows through
 * `transition()`: only declared edges are allowed (illegal edges THROW, never
 * silently write), every change appends a `work_item_events` audit row in the
 * SAME transaction, sticky terminals (`done`/`cancelled`) are left
 * only under explicit human authority, the self-review ban is structural, and
 * the bounce rule (`in_review → executing`) counts `rounds`. The GRS-003a
 * reconciler and the (phase-2) dispatcher are consumers of this module, not
 * competitors to it.
 */

export type TransitionErrorCode =
  | 'not-found'
  | 'illegal-edge'
  | 'human-required'
  | 'self-review-banned'
  | 'children-open'
  | 'conflict';

export class TransitionError extends Error {
  readonly code: TransitionErrorCode;
  constructor(code: TransitionErrorCode, message: string) {
    super(message);
    this.name = 'TransitionError';
    this.code = code;
  }
}

export interface TransitionOptions {
  /** Caller is a human surface (operator web/API). Required to LEAVE a sticky
   *  terminal (`done`/`cancelled`). Agent/system callers never set it. */
  human?: boolean;
  /** Explicit status update from a human/tool surface. A manual move INTO
   *  `executing` is a start action and is legal only from backlog and, for
   *  the operator resuming stopped work, blocked;
   *  reconciler derivation and review bounces deliberately leave this unset. */
  manual?: boolean;
  /**
   * The calling session's id (the GRS-017 identity seam), when the transition
   * comes from an agent. Enforces the SELF-REVIEW BAN (design §1.5): a session
   * that is one of the item's linked non-phase execution attempts cannot move
   * the item to `done` — its reviewer does (workflow phases are not producers).
   */
  callerSessionId?: string;
  /** The caller owns an ancestor and closes from review: the one `done` the ban above gives way to. */
  ancestorOwnerClose?: boolean;
  /**
   * The agent lane. The calling surface has already held the move to
   * `isAgentLaneMove`, whose pairs are all declared edges, so only the
   * manual-start rule is skipped: an agent that unblocked a Todo may put it
   * straight back to work. Sticky terminals still need `human`.
   */
  agent?: boolean;
  /**
   * Marks an `in_review → executing` transition as a review BOUNCE (implied for
   * a manual human one): `rounds` increments, and at the policy's max rounds the
   * item goes to `blocked` INSTEAD, recorded as an escalation (design §1.3 —
   * bounded loops end in front of the operator, never spin). */
  bounce?: boolean;
  /** Why this block is a block; read only when `to` is `blocked`, and
   *  `blocks.ts` owns what each kind does. Absent, a block means `needs_input`:
   *  never `dependency`, which tells the board the Todo waits on other work and
   *  lets the release sweep send it back to the queue once that work is done. */
  blockKind?: BlockKind;
  /**
   * Close this item's open descendants along with it, so recording one
   * decision costs one action instead of one per sub-task. Read only for a
   * `done` target carrying `human` — the same authority pairing `archiveWorkItem`
   * requires for cascade-cancel, because a cascade closes work its caller never
   * looked at.
   */
  cascade?: boolean;
  /**
   * Take back the close this Todo stands on. Legal from `done` to the status that close took it from, and to nothing
   * else; brings back what the close cleared and the descendants it cascaded to (`undo-close.ts`). Needs `human`, as
   * every exit from a sticky terminal does.
   */
  undoClose?: boolean;
  /**
   * Closing into `cancelled`: the calendar drops this Todo because this earlier one was skipped (specs/024-calendar-order,
   * research R6). The close keeps what it cleared, as a move into `done` does. Only `calendar/orders/skips.ts` sets it.
   */
  skippedFor?: string;
  /**
   * Take back the skip this Todo stands on, made for this earlier one. Legal from `cancelled` to the status that skip took
   * it from, and to nothing else. Needs no `human`: whoever opened the earlier one again did. Only `calendar/orders/skips.ts` sets it.
   */
  undoSkip?: string;
  /** Why this stop will end: the moment a clock-wait is over, or what
   *  has to happen and who has to do it. Stored only when the move lands in
   *  `blocked`; leaving it deletes whatever was stored. */
  stopCause?: TodoStopCause;
  /** The decision this move is the answer to or the withdrawal of: it leaves `blocked` on the decision's own say-so, so the
   *  decision is not withdrawn by it. Set only by `decisions/service.ts`. */
  decision?: string;
  /** Free-form audit payload (critique text, verdict, reason) stored on the event. */
  detail?: Record<string, unknown>;
}

export interface TransitionResult {
  item: WorkItem;
  /** True when a bounded-loop rule — review rounds or block recurrences —
   *  stopped the Todo in `blocked` as an escalation to the operator. */
  escalated: boolean;
  /** The committed audit event for an actual status write. Undefined for no-ops. */
  event?: WorkItemEvent;
}

// The status-change bridge lives with the other live listener (`live-events.ts`)
// and is re-exported here, because this write path is what registering against
// it actually observes.
export { addTodoCommittedStatusListener, addTodoStatusChangeListener, setTodoStatusChangeListener, type TodoStatusChangeEvent, type TodoStatusChangeListener } from './live-events.js';
// Assignment answers who owns a Todo, not where it sits, so it has its own
// module — re-exported here because its callers reach for both through this
// one import.
export { assignWorkItem } from './assignment.js';

/** Exported for `assignment.ts`: both writes stamp the same provenance so one
 *  event reader covers them. */
export function todoProvenanceSnapshot(
  item: Pick<WorkItem, 'source' | 'department' | 'assignee'>,
): Pick<WorkItem, 'source' | 'department' | 'assignee'> {
  return {
    source: item.source,
    department: item.department,
    assignee: item.assignee,
  };
}

/**
 * Move a work item to `to` under the edge map. Throws `TransitionError` on an
 * unknown item, an undeclared edge, a sticky-terminal exit without human
 * authority, or a self-review `done`. Returns the updated item. The status
 * write, rounds bump, and audit event(s) commit in ONE transaction; the write
 * is optimistic (`WHERE status = <from>`) so a concurrent writer surfaces as a
 * `conflict` error instead of a silent clobber.
 */
export function transition(id: string, to: WorkItemStatus, actor: string, opts: TransitionOptions = {}): TransitionResult {
  const db = initDb();
  const effects: { withdrawn?: ReturnType<typeof withdrawOpenDecisionOfTodo>; reopened?: ReturnType<typeof restoreClosed>['reopened'] } = {};
  const txn = db.transaction((): TransitionResult => {
    const item = getWorkItem(id);
    if (!item) throw new TransitionError('not-found', `work item ${id} not found`);
    const from = item.status;
    const blockKind: BlockKind | null = to === 'blocked' && !opts.undoClose && !opts.undoSkip ? (opts.blockKind ?? DEFAULT_BLOCK_KIND) : null;
    // Taking a skip back is refused wherever the Todo does not stand on it, at the status asked for included.
    if (from === to && !opts.undoSkip) {
      // An explicit kind that differs from the one on record is the same stop
      // understood differently: the record follows it, with no status event.
      if (to === 'blocked' && opts.blockKind) restateBlockKind(db, id, opts.blockKind, new Date().toISOString());
      // A new cause on the same stop (a re-park) is not a no-op, and on a sticky stop it is the human's.
      const changed = opts.stopCause && to === 'blocked' ? changedStopCause(db, id, opts.stopCause) : undefined;
      if (!changed) return { item, escalated: false }; // no-op: no write, no event
      if (STICKY_STATUSES.has(from) && !opts.human) throw new TransitionError('human-required', `work item ${id} is ${from} — changing why it is stopped is a human decision (operator surface only)`);
      return restateStopCause(db, item, { merged: changed, stated: opts.stopCause!, actor, detail: opts.detail });
    }

    if (STICKY_STATUSES.has(from) && !opts.human && !opts.undoSkip) {
      throw new TransitionError(
        'human-required',
        `work item ${id} is ${from} — leaving a sticky terminal is a human decision (operator surface only)`,
      );
    }
    const undone = opts.undoSkip ? skipToUndo(db, id, to, opts.undoSkip) : opts.undoClose ? closeToUndo(db, id, to) : undefined;
    // The operator sending work back from review is the review bounce (below).
    const bounce = opts.bounce || (opts.human === true && opts.manual === true && from === 'in_review' && to === 'executing');
    if (!opts.agent && !bounce && !undone && opts.manual && to === 'executing' && from !== 'backlog' && from !== 'blocked') {
      throw new TransitionError('illegal-edge', `illegal manual transition ${from} → ${to} for work item ${id}: ${illegalEdgeRule(from, to)}`);
    }
    if (!undone && !EDGES[from].has(to)) {
      throw new TransitionError('illegal-edge', `illegal transition ${from} → ${to} for work item ${id}: ${illegalEdgeRule(from, to)}`);
    }
    if (to === 'done' && opts.callerSessionId && !opts.ancestorOwnerClose) {
      const linked = listSessionsByWorkItem(id);
      // A session the operator detached from the Todo is no longer linked, but it executed it all the same (A4).
      const detachedExecutor = openTodoDetachments(id).some((d) => d.sessionId === opts.callerSessionId && d.role === 'execute');
      if (detachedExecutor || linked.some((s) => s.id === opts.callerSessionId && isExecutionAttempt(s))) {
        throw new TransitionError(
          'self-review-banned',
          `session ${opts.callerSessionId} executed work item ${id} and cannot mark it done — a reviewer does (self-review ban)`,
        );
      }
    }

    // The authorized cascade runs FIRST, so the gate below meets a tree
    // whose children are already closed. Without the flag nothing changes: the
    // gate's refusal stays the default answer, word for word.
    const subTodos = to === 'done' && opts.cascade && opts.human ? cascadeCloseDescendants(db, item, actor) : [];

    // Roll-up gate (Todos v2): a container cannot be closed over open children.
    if (to === 'done' || to === 'cancelled') {
      const openChild = db
        .prepare("SELECT id FROM work_items WHERE parent_id = ? AND status NOT IN ('done', 'cancelled') LIMIT 1")
        .get(id) as { id: string } | undefined;
      if (openChild) {
        throw new TransitionError(
          'children-open',
          `work item ${id} still has open children (e.g. ${openChild.id}) — close or cancel them first`,
        );
      }
    }

    // The bounce rule: work sent back always returns to executing; `rounds`
    // only counts how many times that has happened.
    let target = to;
    let rounds = item.rounds;
    if (bounce && from === 'in_review' && to === 'executing') rounds += 1;

    // The block-loop breaker: the same bounded-loop shape one level down, so a
    // block that keeps coming back for the same reason ends at the operator
    // instead of cycling between a cron that unblocks and an agent that re-blocks.
    const block = blockKind ? resolveBlock(db, item, blockKind) : null;
    if (block) target = block.target;
    const escalated = block?.escalated === true;

    // Optimistic write: 0 rows changed = someone moved it between our read and
    // this write (cross-process only — better-sqlite3 calls are synchronous).
    const now = new Date().toISOString();
    const closing = target === 'done' || target === 'cancelled';
    const kept = target === 'done' || (target === 'cancelled' && opts.skippedFor !== undefined);
    const closed: CloseRecord = kept ? { ...readCloseRecord(db, id, from), ...(subTodos.length > 0 ? { subTodos } : {}) } : {};
    const result = db
      .prepare(`UPDATE work_items SET status = ?, rounds = ?, updated_at = ?, version = version + 1${
        closing ? ', closed_at = COALESCE(closed_at, ?)' : ', closed_at = NULL'
      } WHERE id = ? AND status = ?`)
      .run(...(closing ? [target, rounds, now, now, id, from] : [target, rounds, now, id, from]));
    if (result.changes === 0) {
      throw new TransitionError('conflict', `work item ${id} changed concurrently (expected status ${from})`);
    }

    if (closing) {
      const dispatch = dropOccurrenceDispatch(db, id, actor);
      if (kept && dispatch) closed.dispatch = dispatch;
    }
    // A Todo reopened on a personal board takes the owner again: the fill leaves closed Todos as they were.
    else if (from === 'done' || from === 'cancelled') fillBoardPerson(db, [id], { setBy: actor });
    const releasedSessions = target === 'backlog' && !undone ? releaseSelfStartedLinks(db, id) : [];
    // The operator resuming stopped work, or sending it back from review,
    // answers the incident the recovery sweep classified before it (the sweep
    // reads only runs that ended after this move, `latestOperatorResumeAt`, so
    // it will not write it back).
    if ((from === 'blocked' || from === 'in_review') && target === 'executing' && ((opts.human && opts.manual) || opts.bounce)) clearWorkItemRecovery(id);

    if (block) recordBlock(db, id, block, now);
    // Only a successful completion resets the block history; `cancelled` keeps
    // it, because abandoning work is not evidence its blocks were resolved.
    if (target === 'done') clearBlockRecord(db, id);
    // A decision the Todo was blocked on is withdrawn with the wait, in this transaction, unless the move is the decision's own.
    if (from === 'blocked' && target !== 'blocked' && !opts.decision) {
      effects.withdrawn = withdrawOpenDecisionOfTodo(db, id, closing ? 'todo-closed' : 'todo-moved', now);
      if (kept && effects.withdrawn) closed.decision = effects.withdrawn.id;
    }
    // The stop's cause belongs to the stop, so it is written with the
    // status that made it true and deleted the moment the Todo is no longer
    // stopped — a countdown can never outlive the wait it was counting.
    if (target !== 'blocked') clearStopCause(db, id);
    else if (escalated) {
      // An escalation waits on the operator, not a clock: a park would release it
      // back to the queue on its date and restart the loop this just ended.
      clearStopCause(db, id);
      if (opts.stopCause?.unblockHint) writeStopCause(db, id, { unblockHint: opts.stopCause.unblockHint }, now);
    } else if (opts.stopCause) writeStopCause(db, id, opts.stopCause, now);

    const restored = undone ? restoreClosed(db, id, undone, actor, now) : undefined;
    effects.reopened = restored?.reopened;

    const event = appendWorkItemEvent({
      workItemId: id,
      kind: escalated ? 'escalated' : 'status_change',
      fromStatus: from,
      toStatus: target,
      actor,
      detail: {
        ...(opts.detail ?? {}),
        ...(opts.skippedFor !== undefined ? { skippedFor: opts.skippedFor } : {}),
        ...(bounce ? { bounce: true, rounds } : {}),
        ...(releasedSessions.length > 0 ? { releasedSessions } : {}),
        ...(Object.keys(closed).length > 0 ? { closed } : {}),
        ...(undone ? { undoneClose: undone.eventId } : {}),
        ...(block?.escalated ? { reason: 'block_loop_detected', blockKind, recurrences: block.recurrences } : {}),
        // An escalation stops the Todo for the operator: recovery must read it
        // as a declared block, whoever the actor was.
        ...(escalated ? { declared: true } : {}),
        todoProvenance: todoProvenanceSnapshot(item),
      },
    });

    // A child settling is recorded with the move, so its parent's owner is
    // woken for it (child-settle-wake.ts): a rollback drops the row with the
    // move, and a crash after the commit leaves it for the sweep.
    // A board member's close never queues a parent wake, whatever the tree: members start, wake and
    // steer no agent. Nor does an undo that came before anyone was told of the close: for them nothing happened.
    if (!isMemberIdentity(actor) && !restored?.wakeDropped && isChildSettle(item.parentId, from, target)) recordChildSettle(db, item.parentId!, event);
    if (undone) undoCascade(db, id, undone.record, actor);

    return { item: getWorkItem(id)!, escalated, event };
  });
  const result = holdLiveSignalsUntilCommit(txn);
  // The card, resolved or open again, reaches the asker's chat once the move has committed (a rollback of an enclosing transaction drops it).
  const decision = effects.withdrawn ?? effects.reopened;
  if (decision) runAfterCommit(() => announceDecision(decision));
  // The board's live signal belongs to the status write, not to the HTTP
  // routes. The reconciler, a cascade and the recovery controller all commit
  // here with no route to announce them, so the dashboard stayed stale until a
  // reload. The route lanes suppress their own duplicate
  // (`persistTodoMutationActivity`).
  if (result.event) {
    const { fromStatus, toStatus } = result.event;
    notifyTodoChanged(result.item, 'status-transitioned', opts.callerSessionId, undefined, fromStatus && toStatus ? { fromStatus, toStatus } : undefined);
  }
  // The status bridge feeds operator automation (workflow triggers) that can start agents; a member's
  // move is not an input to it.
  if (!isMemberIdentity(actor)) notifyTodoStatusChange(result.event, result.item);
  // Housekeeping that follows the Todo's state, whoever moved it: members included.
  notifyTodoCommittedStatus(result.event, result.item);
  return result;
}

/** Convenience: the reconciler's derived writes (agent-free, event-audited).
 *  Returns undefined instead of throwing on conflict/sticky races — derivation
 *  is best-effort truth-keeping, not authority. */
export function transitionDerived(id: string, to: WorkItemStatus, actor: string, detail?: Record<string, unknown>, blockKind?: BlockKind): WorkItem | undefined {
  try {
    return transition(id, to, actor, { ...(detail ? { detail } : {}), ...(blockKind ? { blockKind } : {}) }).item;
  } catch (err) {
    if (err instanceof TransitionError) return undefined;
    throw err;
  }
}
