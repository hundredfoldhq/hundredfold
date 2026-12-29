Contributor notes. For how to use this, see [Detach a chat](../session-detach.md).

# Detaching a session from its children

(To take a session off a Todo instead, see [detaching a session from a Todo](todo-session-detach.md).)

A session that hands work off and has nothing left to do with the answer can stop hearing about
it. **Detaching** tells the gateway that session `P` no longer wants automatic updates from a
child `C`, or from anything that reports up through `C`. The children keep running. Their
transcripts and their Todos stay the record; `P` reads them when it wants to.

Without it, every child's end of turn, every Todo it settles and every hourly child check wakes
`P`, and each wake is a paid turn. Detach is for fire-and-forget delegation.

## What it does

- **Nothing a detached child does automatically wakes `P`.** The paths are listed
  [below](#the-wake-paths-it-gates).
- **It is one direction.** `P` can still message a detached child. The child's answer to that
  message is an automatic reply, so it does not wake `P` either.
- **It covers the subtree.** A grandchild reports to `P` through `C`, so detaching `C` silences
  it too. A session is judged by the chain it reports through (the delegator recorded for it,
  else the session that spawned it), so a child delegated to by `P` but spawned by someone else
  is `P`'s to detach, and detaching it does not send its updates to the other parent: they are
  dropped. A delegation that has landed in a live session whose brief has not started yet is already
  part of the tree: detach and detach-all name it, and its later reports are gated. One walk decides this
  for the relay, the routes, the refusal, every gate and the child check.
- **It survives a stop.** A stopped child that is started again must not begin waking `P`. A
  detachment goes away only when either session is deleted, or on re-attach.
- **It covers the children there are now.** A child created after `P` detached from its siblings
  is attached, unless it was created with `notifyParent: false`.
- **Suppressed wakes are counted.** The detachment keeps how many it dropped, and a session read
  reports it.

## Detach and re-attach

From a session, through the existing `stop_session` tool, with the `detach` flag:

| Call | Effect |
| --- | --- |
| `stop_session { sessionId: <child>, detach: true }` | Detach from that child. |
| `stop_session { sessionId: <your own id>, detach: true }` | Detach from every current child. |
| `stop_session { sessionId: <child>, detach: false }` | Re-attach to that child. |
| `stop_session { sessionId: <your own id>, detach: false }` | Re-attach to every child you detached from. |

With `detach` set, nothing is stopped. Without it `stop_session` is the stop it always was.

The same operations are HTTP routes for the operator and the web app:
`POST /api/sessions/:id/detach` with `{ "childSessionId"? }` (omitted, or the session's own id,
means all current children) and `POST /api/sessions/:id/reattach` with `{ "childSessionId" }`
(the session's own id means all). Only the session itself, or the operator, may call them. The
child, a session above `P` and any other session get a 403, and a session that is not in `P`'s
reporting tree is a 404. Both calls are idempotent. `GET /api/sessions/:id` reports
`detachments` (the children this session has detached from, with when, by whom, and how many
wakes were dropped) and `parentDetached` (set on a child whose parent stopped listening).

**Detach also tidies what is already waiting.** In the same step the gateway withdraws the wakes
queued for `P` that have not started and carry only updates from detached sources (a batch that
also carries a live child's update stays), drops a reply a child was holding for `P`, and
disarms `P`'s child-check heartbeat when no attached open child is left.

**Re-attach queues nothing.** The next report from the child wakes `P` again. What was dropped
while detached is not replayed. The result carries the child's status, its last activity and its
Todo's status, so `P` can see where it stands.

## The Todo refusal

Detaching is refused, with a 409 that names the Todos, when it would stall `P`: when `P` owns an open
Todo (executing, or blocked on someone) and that Todo has child Todos that are not closed and are executed
in the subtree being detached. "Owns" is judged the way the Todo-tree wake picks its target: `P` is the
session a wake about that Todo's children would reach, so a Todo it created or was delegated, with no execute
link, counts as well as one it executes. Those Todos reach `P` only by waking it when they settle, so `P`
would wait for ever. Wait for them to settle, or move your own Todo out of `executing` and `blocked`, and
try again. Nothing is written on a refusal, and detach-all is refused as a whole when one child blocks.

The refusal is checked once, at detach. A Todo can change afterwards: it can be sent back to executing, a
backlog child can be executed later by the subtree, and the owner can fall back onto `P`. So the wake is
judged again when it is sent: **a Todo-tree wake to the session that owns the open parent Todo is always
delivered**, and it does not count as suppressed. Detachment never silences the wakes of a Todo `P` is
working at that moment. A wake about a Todo that has left `executing` and `blocked` is not sent at all, as
before.

## `notifyParent: false`

`spawn_session` and `delegate_task` take `notifyParent`, a boolean. Only `false` changes
anything. It makes the new child detached **from the moment it exists**: the detachment is
written in the same transaction as the session, before its first turn can start, so not even
that turn wakes `P`. Detaching afterwards would leave a window in which it already had. The
detachment is recorded as made by creation, and no child check is armed for it.

- On `delegate_task` the same Todo refusal runs first, before any Todo, claim or session is
  touched.
- A delegation that lands in a session the delegate already has on the Todo detaches `P` from
  that session.
- The brief tells the child that the delegator is not listening and not to message it with the
  result. A delegate is told to leave its outcome on the Todo (a comment, then `in_review`); a
  spawned session is told to put it in its final reply. The result hint tells the caller that
  the child will not wake it, and to use `read_session` or the Todo.
- It detaches the caller, so a session may use it only with itself as the parent (the default). Naming another
  session as the parent is a 403, with nothing created; the operator may name any.
- It only ever adds a detachment, and re-attach is always explicit. A later delegation into a live session the
  caller is still detached from, with `notifyParent` omitted or `true`, leaves the detachment in place. The
  answer reports the stored state (`notifyParent: false`), the brief tells the delegate nobody is listening,
  no child check is armed, and the Todo refusal runs as it does for the flag. When it refuses such a
  delegation, the 409 names the session and the step that fixes it: re-attach with
  `stop_session { sessionId, detach: false }`, then delegate again.
- The result and its hint follow what the gateway stored, not what the call asked for. A replay of a keyed
  delegation echoes the stored state too, and a flag the caller may not use is refused before the replay is answered.
- A non-boolean value is a 400. A call with no session to detach (the operator's own) records
  nothing.

## The wake paths it gates

All of these are dropped when the source is below a detached child. The ones that go through an
outbox delivery are recorded as dead-lettered with the reason `detached`; the Todo-tree ones as
a child settle with the outcome `detached`.

1. The end-of-turn reply or error a child relays to its parent.
2. A reply relayed from outside a gateway turn (an external turn).
3. A held interim reply being released (and the held reply is dropped at detach).
4. The usage-limit "paused" notice.
5. The usage-limit "resumed" notice.
6. The delegation-completion recovery at start-up.
7. A retry, or a start-up replay, of a delivery claimed before the detach.
8. A wake already accepted into `P`'s queue but not yet started.
9. A Todo-tree wake when a child Todo settles, including its re-dispatch fallback.
10. A quiet-child escalation: it falls through to the next target and never reaches `P`.
11. The hourly child check: a detached child is not an open child.
12. The stall notice about `P`'s own message to a detached child.
13. An @mention of `P`'s agent by the subtree, when it would wake `P`.
14. A reply to `P`'s comment by the subtree.

The subtree of a comment's author includes a session that works a Todo below the detached child's Todo
(one the Dispatcher started reports to nobody, so no chain of sessions reaches it).

Not gated: a manager-visibility notice (about a delegation, sent to a manager), a session's own
resume, restart and background-task wakes, and `P`'s own heartbeats.

## A deliberate message still arrives

`send_to_session` from the subtree to `P`, on purpose, is delivered and wakes `P`. Direct messaging
is used for more than delegation, and detaching does not make it a mute. A child that is told to
"send your outcome to the requesting session" would still wake `P`, which is why the
`notifyParent: false` brief tells it not to.

## Where escalations go

A suppressed update is not rerouted to any other session. A Todo that goes quiet or settles keeps
its existing routing: the Todo's review addressee, the quiet-watch fallback to a comment on the
Todo, the stall check, and the sessions-needing-attention view. They reach the operator or the
Todo's own parent owner, never the detached `P`. The child's transcript and its Todo are the
record.

## See also

- `spawn_session` and `delegate_task` also take `fallbackMode` and `engine`:
  [Per-session fallback mode](../session-fallback-mode.md).
