Contributor notes. For how to use this, see [Detach a chat](../session-detach.md).

# Detaching a session from a Todo

A Todo keeps one session per agent, and every Dispatch, delegation, @mention and comment reply
for that agent is delivered into it. When that session has gone stale (it spawned helpers instead
of delegating, or it sits idle on a direction the operator has abandoned) the operator can take it off
the Todo and start a fresh run with Dispatch, without reassigning anything. This is separate from
[detaching a session from its children](session-detach.md), which governs which wakes reach a parent
session.

## What detaching does

The link is **moved**. The session's own `work_item_id` and role are cleared, so everything that asks
"is this session linked to the Todo" now answers no, and a row in `work_item_session_detachments`
holds the link of record: the Todo, the role it had, who detached it and when. In one transaction:

- the session is no longer the agent's session on the Todo, and the briefs that landed in it are
  forgotten;
- the claim it held on the Todo is released, and its open run is closed `abandoned` with the error
  text `detached` (the run outcomes are a fixed set, so there is no `detached` outcome);
- queued wakes that carry only this Todo's work (or a sub-task's) are withdrawn and dead-lettered
  `todo-detached`;
- the sessions it delegated to on the Todo's work stop reporting to it, and it stops hearing from them
  (a session-to-session detachment per delegate, stamped `todo-detachment:<id>`, which re-attach
  undoes and nothing else does; the delegate's recorded hop stays and goes to nobody, so it reports to neither the
  session nor its session parent, and re-attach does not restore it: the session delegates again if it needs to);
- a `session_detached` event goes on the Todo's trail, and the Todo's version advances.

What does **not** change: the Todo's status, the session's spend (the Todo's, the tree's and the
department's spend all keep counting it), and its history. A session with a detachment row can no
longer be deleted (the delete is refused before anything is stopped, so a running detached session keeps running). A detached session cannot be linked again to the Todo or to a Todo below it until
it is re-attached; linking it to a Todo outside that tree moves it there.

### The evidence floor

Taking an execute attempt out of the Todo's attempts would uncover the next older one, and a failed
older attempt would then derive `blocked` or start a recovery. So a detach of an execute-role session
raises the evidence floor to that session's own last activity (the event carries it as
`evidenceFloorAt`): attempts up to that point stop speaking, and a newer attempt that failed afterwards
still counts. Both floors the reconciler and recovery read take the highest value across their sources,
and recovery drops runs a detach closed.

## What a detached session no longer hears or does

Detaching also closes every other way the Todo could reach the session or let it act:

- **Deliveries.** A delivery from the Todo (a mention, a reply, a quiet-child nudge, a child-settled
  wake, a delegation brief) to a session detached from that Todo, or from any Todo above it, is
  refused where it is claimed: its row is written dead-lettered `todo-detached`, and nothing is
  sent. A delivery claimed before the detach and tried afterwards is dead-lettered at the message
  route the same way. Refused rows do not count against a Todo's agent-reply cap. A deliberate
  `send_to_session` to the session is never refused.
- **Owner resolution.** A detached session is never the owner session of the Todo or of anything
  below it, so child-settle wakes, quiet-watch escalations and mentions go to the next owner, or to
  nobody; and the hourly child watch no longer counts work below the Todo as its open work.
- **Writes.** A detached session that calls status, assign, dispatch, dispatch-config, labels, delegations
  or edit on the Todo, or on a Todo below it, gets a 403 `SESSION_DETACHED_FROM_TODO`. So does creating a
  Todo under it, or moving a Todo into or out of its subtree. Comments, attachments, relations and sprint
  moves are still accepted. The self-review ban still treats a detached executor as having produced the Todo.
- **The Dispatcher.** A Dispatcher stays spent after the session it delegated to is detached: the
  hand-off is judged from the Todo's history (`session_linked` via delegation, or `delegation_landed`
  when a brief landed in a session already linked to the Todo), not from the delegate's live rows.

With the only worker of an `executing` Todo detached, the stall check, recovery and the quiet watch
treat it as a Todo with no worker: nobody is woken, and the operator's desk is as it is today.

## HTTP

Both routes are the operator's. A session caller (a detached session re-attaching itself included) is
refused with a 403, and members of a board cannot reach them. An unknown Todo is a 404 for everyone.

`POST /api/work-items/:id/sessions/:sessionId/detach` with `{ "stop"?: boolean }`:

| Status | When |
| --- | --- |
| 200 | Detached, or already detached (`alreadyDetached: true`, answered before the root check) |
| 400 | A malformed Todo id, or `stop` that is not a boolean |
| 404 | Unknown Todo or session |
| 409 `NOT_A_ROOT` | The session is not linked to this Todo |
| 409 `STOP_CHOICE_REQUIRED` | `stop` was omitted and the session is running, waiting, idle with background work, or interrupted with a restart resume pending |

`stop: true` commits the detach first, then stops the session as Stop does today; the answer carries
`stopped` and, if the stop failed, `stopError` (the detach stands). `stop: false` leaves it running.

`POST /api/work-items/:id/sessions/:sessionId/reattach`:

| Status | When |
| --- | --- |
| 200 | Re-attached, or already attached (`alreadyAttached: true`) |
| 409 `NOT_DETACHED` | The session was never detached from this Todo |
| 409 `REATTACH_CONFLICT` | Another live session of the same agent works the Todo (`sessionId` names it) |
| 409 `ANCESTOR_DETACHED` | The session is still detached from a Todo above (`workItemId` names it; `sessionId` is this session): re-attach it there first |
| 409 `department-boundary` | A department or scope rule refuses the link; the answer is the link rule's own |
| 409 `SESSION_LINKED_ELSEWHERE` | The session carries another Todo now (`workItemId` names it) |

Re-attach is a link: it runs the checks any link runs. It restores the link and role, closes the row (which also ends the detachment's evidence floor), and makes the session the agent's session
again when it can take a message. Nothing suppressed while it was detached is replayed.

Moving a Todo (`PUT /api/work-items/:id/parent`) is refused with 409 `REPARENT_SESSION_DETACHED` when a session
linked to it, or to a Todo below it, is detached from the new parent or a Todo above it. Every caller meets it,
the operator included: it keeps a session from ending up under work it was told to stop hearing about.

## What the Todo page reads

`GET /api/work-items/:id/sessions?tree=1` adds:

- `detached`: each detached root, expanded like a root, with `createdAt`, `createdBy`, `stopped` and
  `role`. A detached session is pruned from the live tree wherever it hangs (under a live Dispatcher,
  say), and `totals` count live nodes only.
- `dispatch`: `{ allowed: true }`, or `{ allowed: false, code, sessionId?, reason }`, from a read-only
  run of the refusals Dispatch makes before it spawns (a done or cancelled Todo, a hold, a start date,
  an execution already under way, a live claim). The page renders this instead of guessing from session
  liveness.

`GET /api/sessions/:id` carries `todoDetachment` (`workItemId`, `createdAt`, `createdBy`, or `null`).

A session the operator stopped on purpose takes no message, so it no longer holds an `executing` Todo:
Dispatch starts a Dispatcher where it used to answer "idle between turns".

## Board hooks

`todo.session_detached` and `todo.session_reattached` are board hook events (see
[board hooks](../board-hooks.md)); the payload carries the session id.
