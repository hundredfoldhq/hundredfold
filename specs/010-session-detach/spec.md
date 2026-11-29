# Feature Specification: Detach a Session from Its Children

**Feature Branch**: `spec/session-detach`

**Created**: 2026-11-29

**Status**: Draft, awaiting the spec gate

**Input**: A session that has delegated work can release itself from updates about its
children, so it stops being woken each time a child replies, finishes or settles. The
children keep running.

## Problem

A session that delegates (`delegate_task`) or spawns (`spawn_session`) stays wired to
everything below it. Each of the following wakes it, starts a turn and spends model
capacity, whether or not it still wants the result:

- the child's end-of-turn reply or error, relayed to the parent;
- replies that arrive outside a gateway turn, and interim replies released from a hold;
- the child pausing on, or resuming after, a usage limit;
- the child messaging it with `send_to_session` (the normal way a child reports back);
- the child's Todo settling, through the Todo-tree wake;
- the gateway-armed hourly "child check" heartbeat;
- a quiet-child escalation;
- a stall notice about a message it sent the child;
- an @mention, or a reply to its comment, posted by the child on a Todo.

There is no way to opt out. A parent that has finished with its tree, or never wanted the
answer, burns a turn on every one of these. For a top-tier model that is the dominant cost of
fire-and-forget delegation.

## Terms

- **Parent**: the session that detaches (`P`).
- **Child**: a session `C` that reports to `P`: its reporting parent (recorded delegator, else
  session parent) is `P`.
- **Subtree of C**: `C`, every session whose reporting chain passes through `C`, the Todos
  any of those sessions execute, and the Todos below them.
- **Detachment**: a durable record "`P` has detached from `C`", with when and who made it.
- **Wake**: anything that queues a message for `P` or starts a turn on it.
- **Detached source**: a wake for `P` whose source (the sending, settling or relaying session
  or Todo) lies in the subtree of a child `P` has detached from.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Detach from one child (Priority: P1)

An orchestrating session hands a piece of work to a child and no longer needs to hear about
it. It detaches from that child. The child keeps working to completion; the parent is not
woken by anything the child or its own descendants do.

**Why this priority**: it is the whole value of the feature. Each avoided wake is a turn not
spent.

**Independent Test**: a sandbox with a fake engine. `P` spawns `C1` and `C2` and detaches
from `C1`. `C1` takes several turns, messages `P`, delegates a grandchild, settles its Todo
and finishes. `P`'s queue stays empty and its turn count does not move. `C2` finishing still
wakes `P` exactly as today.

**Acceptance Scenarios**:

1. **Given** `P` detached from `C`, **When** `C` ends a turn (reply, error or interrupt),
   **Then** no delivery is queued for `P` and no turn starts on `P`.
2. **Given** `P` detached from `C`, **When** `C`'s Todo moves to `in_review`, `blocked`,
   `done` or `cancelled`, **Then** `P` is not woken.
3. **Given** `P` detached from `C`, **When** `C` calls `send_to_session` to `P`, **Then** the
   call is refused with a message telling `C` the session detached and to leave its outcome
   on its Todo instead, and nothing is queued for `P`.
4. **Given** `P` detached from `C`, and `C` has spawned `G`, **When** `G` reports,
   **Then** `G`'s report reaches `C` as today (detaching does not cut a child off from its own
   children) and nothing reaches `P`.
5. **Given** `P` detached from `C1` but not `C2`, **When** `C2` finishes, **Then** `P` is woken
   once, as today.
6. **Given** a wake from `C` was already queued for `P` but had not started when `P`
   detached, **When** the detach lands, **Then** that queued wake is withdrawn; a queued wake
   that also carries an attached sibling's update is still delivered.
7. **Given** a delivery from `C` already claimed in the outbox before the detach, **When** it
   is retried or replayed at startup, **Then** it is dead-lettered as `detached`, not
   delivered.

---

### User Story 2 - Detach from all children, and the heartbeat stops (Priority: P1)

A parent that has finished with its whole tree detaches from all of its children at once. Its
gateway-armed child-watch heartbeat stops at the same time.

**Why this priority**: the hourly child check is the one wake that recurs with nothing
happening below; without stopping it, detaching still leaves a wake per hour per parent.

**Independent Test**: `P` with three children and an armed child-watch heartbeat detaches
from all. The heartbeat is disarmed with reason `children-detached`. No child wakes `P`.

**Acceptance Scenarios**:

1. **Given** `P` has children `C1..Cn`, **When** `P` detaches from all, **Then** a detachment
   is recorded for each current child and the child-watch heartbeat is disarmed.
2. **Given** `P` detached from all, **When** `P` later spawns or delegates a new child,
   **Then** the new child is attached (detach-all is a snapshot, not a mute switch) and the
   heartbeat is armed again as today.
3. **Given** `P` detached from some children only, **When** its remaining attached children
   have all settled, **Then** the heartbeat disarms as today; detached children never count
   as open children.

---

### User Story 3 - Escalations still reach someone (Priority: P1)

A detached child that gets stuck or needs a person must still surface. Session chatter is
dropped; Todo escalations follow the Todo's own routing, which never pointed only at the
detached session.

**Why this priority**: nothing a human needs may silently disappear.

**Independent Test**: `P` delegates a Todo to `C` and detaches. `C` moves its Todo to
`blocked` with `needs_input`; a second child goes quiet; a third moves to `in_review`. Each
appears where the operator (or the Todo's own parent owner, when that is not `P`) already
sees it.

**Acceptance Scenarios**:

1. **Given** `P` detached from `C`, whose Todo is a root Todo (the shape `delegate_task`
   creates), **When** `C` moves it to `in_review` or `blocked`, **Then** it reaches the
   operator's desk exactly as any root Todo does.
2. **Given** `P` detached from `C`, **When** `C`'s Todo goes quiet and the quiet watch
   escalates, **Then** `P` is skipped as a target; the escalation goes to the next target the
   quiet watch already resolves (a parent owner that is not `P`), else a comment on the Todo,
   and the ordinary stall check then reaches the operator.
3. **Given** `P` detached from `C`, **When** `C`'s session ends in error, **Then** it shows in
   the operator's sessions-needing-attention list as today.
4. **Given** a suppressed wake, **When** anyone audits it later, **Then** the record shows what
   was suppressed, for whom and why (`detached`), and the detachment shows how many wakes it
   suppressed.

---

### User Story 4 - Re-attach (Priority: P2)

A parent that detached changes its mind and re-attaches to a child. From then on that child
wakes it as before. Nothing missed while detached is replayed as a wake; the re-attach result
tells the parent the child's current state so it can read on if it wants to.

**Why this priority**: detaching should be safe to try. Without a way back, a mistaken detach
can only be repaired by the operator messaging the parent by hand.

**Independent Test**: detach, let the child finish, re-attach. No wake is queued by the
re-attach. The result carries the child's status, last activity and Todo status. The child's
next turn wakes the parent.

**Acceptance Scenarios**:

1. **Given** `P` detached from `C`, **When** `P` re-attaches, **Then** the detachment is
   removed (kept in the audit trail), no wake is queued, and `C`'s next report wakes `P`.
2. **Given** `P` is not detached from `C`, **When** `P` re-attaches, **Then** the call succeeds
   as a no-op and says so.

---

### User Story 5 - The operator sees and controls detachments (Priority: P3)

On a session's page the operator sees which children it has detached from (and a child's page
shows that its parent detached), and can detach or re-attach on the session's behalf.

**Why this priority**: legibility. A detached child that nobody listens to must be visible, or
its work looks orphaned.

**Independent Test**: in the web app, the parent's page lists its children with a detached
marker and a detach / re-attach control; the child's page says the parent stopped listening
and when.

**Acceptance Scenarios**:

1. **Given** `P` detached from `C`, **When** the operator opens `P`, **Then** `C` is marked
   detached with the time and the count of suppressed wakes.
2. **Given** the operator, **When** they detach `P` from `C` from `P`'s page, **Then** the effect
   is the same as `P` doing it.

---

### Edge Cases

- **Parent owns an executing Todo that waits on the child's Todo.** If `P` executes Todo `T`
  (or `T` is `blocked` and assigned to `P`'s employee), and the child's Todo is a child of `T`
  that is not yet `done` or `cancelled`, the detach is refused, naming those child Todos.
  `T` relies on those wakes to finish; detaching would stall it. `P` can wait, or move `T` out
  of `executing`/`blocked` first (once `T` is in `in_review` or closed, its children's reviews
  already go to the operator and their settles no longer wake `P`). Detach-all is refused
  as a whole on the same condition, naming the children that block it.
- **Child is not `P`'s.** Detaching from a session that does not report to `P` (directly or
  through a chain) is refused as not found.
- **A child tries to detach its parent.** Refused: only the parent session itself or the
  operator can create or remove `P`'s detachments.
- **`P` messages a detached child.** Allowed; detaching is one-directional. A stall notice
  about that message is suppressed, because it is about the detached child.
- **The child is stopped.** The detachment stays: a stop is recoverable, and a resumed child
  must not start waking `P` again. Detachments are removed only when either session is
  deleted.
- **A child turn that answers a message from a third session.** The reply goes to that third
  session, as today; detachment only affects wakes whose recipient is `P`.
- **Two parents.** A child whose recorded delegator is `P` but whose session parent is `Q`
  reports to `P`. Detaching `P` does not reroute its reports to `Q`; they are dropped.
- **Skip-level manager visibility notices** are about a delegation, sent to a manager, not to
  `P`. Out of scope.
- **Usage-limit hops of `P` itself** replay notices already in `P`'s transcript; no new wake.
  Out of scope.

## Requirements *(mandatory)*

### Functional Requirements

**Surface**

- **FR-001**: An agent MUST be able to detach its own session from one child, from all of its
  current children, and to re-attach to a child, through its existing session tool set, without
  a new core tool. The call names the child, or the caller's own session to mean all.
- **FR-002**: The gateway MUST expose the same operations over HTTP for the operator and the
  web app, and report a session's detachments (child, when, by whom, suppressed count) on the
  session read.
- **FR-003**: Only the parent session itself or the operator MAY create or remove the parent's
  detachments. Every other caller, including the child and any other session above the
  parent, is refused.
- **FR-004**: The call MUST refuse a child that is not in the parent's reporting tree.
- **FR-005**: The call MUST refuse when the parent executes, or its employee holds blocked, a
  Todo with not-yet-closed child Todos executed in the subtree being detached, and name them.

**Gating (every wake path)**

- **FR-010**: No wake for `P` from a detached source MAY be queued or started, on any of these
  paths:
  1. end-of-turn reply or error relay;
  2. reply relayed from outside a gateway turn;
  3. held interim reply released (and the held reply is dropped at detach);
  4. usage-limit paused notice;
  5. usage-limit resumed notice;
  6. delegation-completion recovery at startup;
  7. retry or startup replay of an outbox delivery claimed before the detach;
  8. a wake already accepted into `P`'s queue but not yet started;
  9. Todo-tree wake on a child Todo settling, including its re-dispatch fallback;
  10. quiet-child escalation (falls through to the next target, never to `P`);
  11. the child-watch heartbeat (detached children are not open children; arming is skipped
      for them);
  12. `send_to_session` from the subtree to `P` (refused with a reason the sender can act on);
  13. lateral stall notice about `P`'s own message to a detached child;
  14. @mention of `P`'s employee by the subtree, when it would wake `P`;
  15. reply to `P`'s comment by the subtree.
- **FR-011**: Each gate in FR-010 MUST have a test that fails when that gate is removed.
- **FR-012**: A suppressed outbox delivery MUST be recorded as dead-lettered with reason
  `detached`; a suppressed Todo-tree row with outcome `detached`; and the detachment's
  suppressed count incremented.
- **FR-013**: At detach time the gateway MUST withdraw queued, not-started wakes for `P` that
  carry only detached-source updates, and leave mixed ones in place.
- **FR-014**: Detach-all MUST disarm `P`'s child-watch heartbeat when no attached open child
  remains.

**Routing of what is suppressed**

- **FR-020**: Suppressed session updates are not rerouted to any other session. The child's
  transcript and its Todo (status, notes, comments) remain the record.
- **FR-021**: Todo escalations from the subtree MUST keep reaching the operator or the Todo's
  own parent owner by the existing routes (review addressee, quiet-watch fallback to a comment,
  stall check, sessions needing attention).

**Reversibility**

- **FR-030**: Re-attaching removes the detachment and queues nothing. Its result carries the
  child's status, last activity and Todo status.
- **FR-031**: Detach and re-attach are idempotent.

**Documentation**

- **FR-040**: The tool's description in the MCP manifest states detach and re-attach in one
  clause within the manifest token budget; the docs describe the behaviour, the escalation
  routing and the Todo refusal.

### Key Entities

- **Detachment**: parent session, child session, created at, created by (the parent or the
  operator), suppressed count. Unique per (parent, child). Removed with either session;
  re-attach removes it and leaves an audit record.
- **Suppression record**: the dead-letter row or Todo-tree row outcome that says a wake was not
  delivered because of a detachment.

## Success Criteria *(mandatory)*

- **SC-001**: In the live sandbox run of User Story 1, the detached parent's turn count and
  queue length are unchanged from the moment of detach to the child's completion (0 wakes), and
  the attached sibling produces the same wakes as on `main`.
- **SC-002**: A fully detached parent has no armed child-watch heartbeat.
- **SC-003**: Each of the 15 wake paths in FR-010 has a red/green test: removing its gate turns
  it red.
- **SC-004**: Every escalation in User Story 3 is visible to the operator without reading any
  transcript.
- **SC-005**: The MCP manifest stays within its token ceiling and the tool count does not grow.

## Decisions for the gate

These are the calls I made where the Todo left a choice. Each has a recommendation; the gate is
where the operator overrides any of them.

1. **Surface**: extend `stop_session` (a `detach` flag: `true` detaches, `false` re-attaches;
   the caller's own id means all children) rather than add a `detach_session` tool. Rung 1 of
   the Footprint Ladder; the manifest has one token of headroom, so the clause is paid for by
   trimming existing prose. A new tool would add a name, description and schema to every
   session's context.
2. **No creation flag in v1**: `spawn_session` / `delegate_task` do not get `notifyParent:
   false`. Detaching straight after the call has the same effect for one extra tool call and
   costs no manifest tokens on two tools. Revisit if agents are seen to want it.
3. **Subtree, one direction**: detaching from `C` covers everything below `C` as far as `P` is
   concerned, but `C` still hears from its own children.
4. **Suppress, do not reroute**: session chatter goes to nobody; Todo escalations use the Todo's
   existing routing, which never relied on `P` alone except in the case the refusal (Edge
   Cases, first bullet) prevents.
5. **@mentions and comment replies are suppressed too** (paths 14 and 15). The comment stays on
   the Todo; the quiet watch and stall check are the backstop. The alternative, letting an
   explicit @mention through, keeps one deliberate channel open but breaks "nothing from those
   children wakes it".
6. **Refuse rather than warn** when `P` owns an executing or blocked Todo that waits on the
   subtree. A warning would be ignored and the parent Todo would stall silently.
7. **No replay on re-attach**: the re-attach result states the child's current state; nothing
   is queued.

## Assumptions

- `delegate_task` without a Todo id creates a root Todo, so the refusal in FR-005 applies only
  when a parent split its own Todo into child Todos and delegated those.
- The outbox's existing dead-letter path for stopped recipients is the model for the
  `detached` reason.
- The fake Claude provider and the existing sandbox scripts are enough for the live run.
