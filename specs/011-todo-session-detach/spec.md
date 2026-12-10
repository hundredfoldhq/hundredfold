# Feature Specification: Detach a Session from a Todo

**Feature Branch**: `spec/todo-session-detach`

**Created**: 2026-12-09

**Status**: Approved at the spec gate on 2026-12-09, as written (see Gate decisions)

**Input**: The operator can remove the association between a Todo and a session that worked
it, so the Todo stops showing that session's tree and a fresh run can be started and shown
cleanly. Modelled on the existing session detach (`specs/010-session-detach`).

## Problem

A Todo keeps one session per employee. The first time an employee is started on a Todo, by
Dispatch, a delegation or an @mention, that session becomes the employee's session on the
Todo. Every later Dispatch, delegation, @mention and comment reply for that employee is
delivered into it, for as long as it can take a message (idle, waiting and interrupted all
count).

The Todo page draws the sessions linked to the Todo and, under each, every session that
reports up to it. A session started with `spawn_session` is not linked to the Todo itself; it
hangs under its parent. So when the session working a Todo spawns helpers instead of using a
tracked hand-off, the whole tree of helpers belongs to the Todo for good.

Nothing removes a session from a Todo. Reproduced on `main` (73763517f) with a Todo
`executing`, assigned to `dev-a`, linked to `dev-a`'s session `S`, which spawned `C1`, `C2`,
and `C3` under `C2`:

| State of `S` | Dispatch | A new delegation to `dev-a` | Todo page |
|---|---|---|---|
| idle | Button shown; server answers 409 "idle between turns, message that session" | Lands in `S` (`reused: true`) | `S` → `C1`, `C2` → `C3` |
| running | 409 | Queued into `S` | same |
| stopped by the operator | 409 "idle between turns" (a bug: `S` takes no message) | New session; `S` stays beside it | two `dev-a` roots, `S` still carrying `C1..C3` |
| error, or Todo reassigned | Starts a Dispatcher | New session | `S`'s tree stays on the page |

The existing session detach (`POST /api/sessions/S/detach`) answers 200 and changes nothing on
the Todo: it governs which wakes reach a parent session, not which sessions belong to a Todo.

The operator's only way out today is to reassign the Todo or wait for the session to error,
and even then the old tree stays on the page.

## Terms

- **Link**: the record that a session belongs to a Todo, and why (execute, review, consult).
- **Root**: a session linked to the Todo directly; the top rows of the Todo's session tree.
- **Subtree of a root**: the root and every session that reports up to it.
- **Employee session on a Todo**: the one session per (Todo, employee) that Dispatch,
  delegations, @mentions and comment replies for that employee are delivered into.
- **Todo detachment**: a durable record "session `S` is detached from Todo `T`", with when, by
  whom, and when (if ever) it was re-attached.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Detach a stale session and start fresh (Priority: P1)

The operator opens a Todo whose session went off the rails: it spawned helpers instead of
delegating, or it is idle on a direction the operator has abandoned. On the Todo page they
choose Detach on that session's row, then Dispatch. A new run starts and the page shows only
the new run; the old session and its helpers sit in a collapsed "Detached" group.

**Why this priority**: it is the whole value of the feature.

**Independent Test**: the reproduction above on a sandbox with the fake engine. Detach `S`
while it is idle, press Dispatch. Dispatch answers 201; the delegation it makes to `dev-a`
starts a new session `S2`, linked to the Todo; the tree's live roots are the Dispatcher and
`S2`; `S` with `C1..C3` is listed under Detached; `S` received no message.

**Acceptance Scenarios**:

1. **Given** an `executing` Todo whose assignee's session `S` is idle, **When** the operator
   detaches `S`, **Then** `S` and its subtree leave the live tree and appear, collapsed, in a
   Detached group with when and by whom, and Dispatch is offered.
2. **Given** `S` detached, **When** the operator presses Dispatch, **Then** a Dispatcher
   starts and the assignee is started in a new session; nothing is delivered to `S`.
3. **Given** `S` detached, **When** anyone delegates the Todo to `S`'s employee, **Then** a
   new session is started for them; `S` receives nothing.
4. **Given** `S` detached and a new session `S2` started for the same employee, **When** the
   operator @mentions that employee in a comment, or replies to `S2`'s comment, **Then** it
   reaches `S2`. If no live session exists for the employee, it starts one as an @mention does
   today. It never reaches `S`.
5. **Given** `S` detached, **When** anything in `S`'s subtree settles, errors or goes quiet,
   **Then** nothing about the Todo is routed to `S`, and the Todo's own escalations (the stall
   check, the quiet watch, the operator's desk) behave as they do for a Todo with no worker.
6. **Given** `S` detached, **When** the Todo's cost is shown, **Then** it still includes `S`'s
   spend, and the Todo's history still says `S`'s employee worked it.

---

### User Story 2 - Detach a session that is still running (Priority: P1)

The session the operator wants to drop is mid-turn. Detach asks whether to stop it too,
defaulting to stop.

**Why this priority**: a running session is the common case for "this went wrong", and a
detached session left running could still act on the Todo.

**Acceptance Scenarios**:

1. **Given** `S` running, **When** the operator chooses Detach, **Then** they are asked to stop
   `S` and detach (the default), or detach and leave it running.
2. **Given** they choose stop and detach, **When** it completes, **Then** `S` is stopped as the
   session Stop does today, and detached.
3. **Given** they choose detach and leave it running, **When** `S` later tries to change the
   Todo's status, assignee or dispatch settings, **Then** the change is refused with a message
   saying the session is detached from this Todo. Its comments on the Todo are still accepted
   and shown with a "detached" marker.
4. **Given** `S`'s subtree has sessions still running, **When** `S` is detached, **Then** they
   keep running; stop-and-detach stops `S` only, as session Stop does today.

---

### User Story 3 - Re-attach (Priority: P2)

The operator detached the wrong session, or wants the old run back. Re-attach on the Detached
row returns it to the live tree.

**Acceptance Scenarios**:

1. **Given** `S` detached and no other live session of the same employee working the Todo,
   **When** the operator re-attaches `S`, **Then** `S` and its subtree return to the live tree
   and `S` is the employee's session on the Todo again (subject to the rules that already
   decide whether a session can take a message).
2. **Given** `S` detached and a newer live session `S2` of the same employee working the Todo,
   **When** the operator re-attaches `S`, **Then** it is refused with a message naming `S2`.
   Detach `S2` first.
3. **Given** a re-attach, **When** it completes, **Then** nothing that happened while `S` was
   detached is replayed to it.

---

### User Story 4 - Dispatch and the rail tell the truth (Priority: P1)

Folded in from a separate defect: the operator should never press a button the server will
refuse, and a session they stopped on purpose should never hold a Todo.

**Acceptance Scenarios**:

1. **Given** an `executing` Todo whose assignee's session was stopped on purpose by the
   operator, **When** the operator presses Dispatch, **Then** a Dispatcher starts (today: 409).
2. **Given** an `executing` Todo whose assignee's session is idle between turns and not
   stopped, **When** the Todo page renders, **Then** it does not offer a Dispatch the server
   will refuse. It names the session holding the Todo and offers Detach (and opening the
   session) instead.

---

### User Story 5 - The session knows it was detached (Priority: P3)

Opening a detached session's chat shows a notice that it was detached from Todo `T`, when and
by whom, with a link to the Todo, the way a detached child session shows its notice today.

---

### Edge Cases

- **A Dispatcher root.** A Todo Dispatcher session is a root like any other and can be
  detached; Dispatch never counts a Dispatcher as the worker anyway.
- **A reviewer or consulted root.** Can be detached. A detached reviewer's verdict is no longer
  routed to the Todo. The self-review ban still treats the detached session's employee as
  having reviewed, not produced.
- **The only worker of an `executing` Todo.** Detaching it leaves the Todo `executing` with no
  worker; the status does not move. The page offers Dispatch; the existing stranded-Todo
  handling (the stall check, auto-start) applies as it does today to a Todo whose worker errored.
- **A child Todo's work under the detached subtree.** Child Todos keep their own sessions and
  links. Their settle wakes, which would have reached `S` as the parent Todo's owner, now go to
  the parent Todo's current owner session, if any; none is not an error.
- **A session detached from one Todo and then linked to another** (a later delegation of a
  different Todo): it moves to the other Todo as any session does today, and the detachment
  record for the first Todo remains as history.
- **A session-detached child (spec 010) and a Todo-detached session** are independent: neither
  implies the other.
- **Concurrency.** Detach racing a delegation or Dispatch for the same employee: exactly one
  outcome. Either the delegation landed in `S` before the detach, and the detach then removes
  it, or it starts a new session. Never a delegation delivered into a session after its detach
  committed.
- **Deleted or archived sessions.** A linked session cannot be deleted today; an archived one
  can still be detached and re-attached.
- **Department-scoped humans.** May detach or re-attach only on Todos they may dispatch. Agent
  sessions may not detach or re-attach at all in this version.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The operator MUST be able to detach any root session from a Todo, from the Todo
  page and over HTTP.
- **FR-002**: Detaching MUST keep what the link meant for cost and history: the Todo's spend
  still includes the session, the record of the link (who, which role, when) and its audit
  events remain, and the self-review ban treats the session's employee exactly as before. The
  live link itself is cleared (amended at the plan gate; see plan.md).
- **FR-003**: A detached session MUST NOT count as the Todo's worker anywhere that question is
  asked: Dispatch's "already being worked" check, the "unlinked executor" check, the claim on
  the Todo (released on detach), the employee's session on the Todo (cleared on detach), the
  Todo's open run (closed on detach), status derivation, the stall and quiet watches, and
  recovery.
- **FR-004**: Nothing about the Todo MUST be delivered to a detached session automatically:
  not Dispatch, not a delegation, not an @mention, not a comment reply, not a child Todo's
  settle wake, not a quiet-watch escalation. A deliberate `send_to_session` to it is still
  delivered (as in spec 010).
- **FR-005**: The Todo's session tree MUST show detached roots and their subtrees separately
  from the live tree, collapsed by default, each with when and by whom it was detached and a
  Re-attach action; the live tree's totals MUST exclude them.
- **FR-006**: Detaching a session that is running or waiting MUST offer stop-and-detach (the
  default) or detach-only. Stop-and-detach MUST stop the session as session Stop does today.
- **FR-007**: A detached session that is still running MUST be refused when it changes the
  Todo's status, assignee, labels-as-dispatch-settings or dispatch configuration, with a
  message naming the detachment. Its comments MUST be accepted and shown with a "detached"
  marker.
- **FR-008**: Re-attach MUST restore the session to the live tree and, when it can take a
  message, as the employee's session on the Todo, and MUST be refused while another live
  session of the same employee is working the Todo. Nothing suppressed while detached is
  replayed.
- **FR-009**: Every detach and re-attach MUST be recorded on the Todo's event log (actor,
  session, whether it was stopped), visible in the Todo's activity, and available to board
  hooks.
- **FR-010**: Dispatch MUST NOT treat a session stopped on purpose as the Todo's worker
  (User Story 4.1).
- **FR-011**: The Todo page MUST NOT offer a Dispatch the server will refuse because an idle
  session holds the Todo; it MUST name that session and offer Detach instead (User Story 4.2).
- **FR-012**: Detach and re-attach MUST be refused for a session that is not a root of the
  Todo, for a Todo or session that does not exist, and for a caller who may not dispatch the
  Todo, each with a message that says which.
- **FR-013**: Detach of an already-detached session, and re-attach of an attached one, MUST be
  a no-op success that says so.
- **FR-014**: A detached session's chat MUST show that it was detached from the Todo (User
  Story 5).

### Key Entities

- **Todo detachment**: Todo, session, the link role it had, detached at, detached by, whether a
  stop was asked for and whether it happened, re-attached at, re-attached by. It holds the link
  while detached: the session's own live link is cleared. At most one open detachment per
  (Todo, session). History is kept.

## Success Criteria *(mandatory)*

- **SC-001**: From a Todo held by an idle or running stale session, the operator can start a
  fresh run in two actions (Detach, Dispatch), with no reassignment and no message to the old
  session.
- **SC-002**: After a detach, zero automatic deliveries reach the detached session in the
  reproduction scenario across Dispatch, delegation, @mention, comment reply and a child-Todo
  settle.
- **SC-003**: The Todo's recorded spend is identical before and after a detach.
- **SC-004**: The page never offers a Dispatch that the server refuses for an idle or stopped
  holder in the reproduction scenario.

## Why this stops where it does

Principle II rung 4: the operator gets a control over a decision they still make. It stops
there on purpose: deciding that a session has gone stale is a judgement the operator asked to
keep. The system-side half is in FR-003 and FR-004. Once the operator decides, every automatic
path respects it without further hand-holding.

Footprint: no new MCP tool and no manifest change. The surface is the Todo page and HTTP
(rung 1, extending the Todo routes and the session-tree response). Agents cannot detach a
session from a Todo in this version.

## Out of scope

- Turning a spawned helper into the Todo's run ("adopt"). Later, if wanted.
- Tagging a specific session in a Todo comment (a separate Todo).
- An MCP tool for agents to detach sessions from Todos.
- Preventing sessions from using `spawn_session` where a tracked delegation was meant.

## Gate decisions (2026-12-09)

The operator approved the spec as written, including the three defaults put to the gate:

1. A detached session left running may comment but may not change the Todo's status,
   assignee or dispatch settings (FR-007).
2. Re-attach is refused while a newer live session of the same employee works the Todo (FR-008).
3. Detaching the only worker leaves the Todo `executing`; no automatic status move.

## Assumptions

- The operator's defaults from the clarify step (2026-12-09): stop-and-detach is the default
  for a running session; adopt is deferred.
- "May dispatch the Todo" is the existing Dispatch authority; it is reused, not redefined.
- The sandbox scripts and the fake Claude provider are enough for the live run.
