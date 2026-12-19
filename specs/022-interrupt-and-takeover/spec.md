# Feature Specification: Interrupt, Takeover and Message Fate

**Branch**: `feat/session-interrupt-takeover` | **Created**: 2026-12-19 | **Status**: Draft for review

## Problem

Three gaps met in one incident. The operator commented on a Todo, "@employee take this over please".
The tagged employee's session then could not do it:

1. `send_to_session { interrupt: true }` to the session working the Todo answered `refused`, because only the
   session a turn reports to may cut it. The message waited behind a long turn, with many tool boundaries passing unused.
2. `assign_work_item` answered 403: the employee neither owned nor managed the Todo, and nothing looked at the
   operator's comment. The Dispatcher, asked for help, is barred from acting or answering once it has handed a Todo on,
   so the asker heard nothing.
3. Nobody could tell what had happened to the message. After the session was stopped, the chat still showed it as
   waiting, and its sender was never told it would not be read.

Both restrictions are deliberate. A cut turn settles without a notice, so a stranger's cut took the result away from
whoever was waiting for it. A Dispatcher that kept acting steered work over decisions the operator had already made.
This feature keeps both protections and removes the dead ends.

## User stories

### US1. Any agent reaches a busy session (P1)

An agent session that is not the target's parent, delegator or requester sends with `interrupt: true`. The target reads
the message at its next tool boundary. Whoever waits on the running turn still hears how it ended.

1. **Given** a target mid-turn on OpenCode server mode or Claude Code, local or remote, **when** an unrelated session
   interrupts, **then** the target reads the message before its next tool call.
2. **Given** a third session waiting on that turn, **when** the turn ends, **then** that session gets exactly one
   end-of-turn notice, and the interrupting session gets none.
3. **Given** a tool call in progress, **then** it runs to its end before anything is cut or read.
4. **Given** a turn the operator started, **then** an agent's interrupt does not reach it; the message waits, and the
   sender is told the operator's turn comes first.

### US2. An operator's takeover happens (P1)

1. **Given** a Todo worked by A, **when** the operator comments "@B take this over" **then** B ends up assignee, A's
   session is stopped at a tool boundary, only B's session works the Todo, and the thread says so. No person does any step.
2. **Given** the operator comments "@B what do you think?", **then** nothing about the Todo moves.
3. **Given** no such operator comment, **when** B claims the operator said so, **then** the gateway refuses and says what
   it looked for.
4. **Given** B asks the Dispatcher that handed the Todo out, **then** the Dispatcher can carry the takeover out, and its
   answer reaches B's session.
5. **Given** no takeover, **then** a Dispatcher that has handed on still cannot message, assign, or dispatch.

### US3. Everyone can see what happened to a message (P1)

1. The sender is told one of: read; waiting, and for what; refused, and why. Each comes with what it can do next.
2. The target's chat shows an unread agent message as waiting, with the reason.
3. **Given** a stopped session, **then** no message in its chat shows as waiting, and each agent sender is told once that
   its message was not delivered.

## Requirements

- **FR-001** Any agent session allowed to message a target may interrupt it. Existing send guards (hop and pair
  budgets, scope, privacy, stopped target) are unchanged and come first.
- **FR-002** An interrupt by a session the turn does not report to never changes who hears the turn's end.
- **FR-003** No interrupt, and no takeover stop, cuts a tool call the engine reports as running.
- **FR-004** A turn the operator started is not interrupted by an agent. An operator-ordered takeover is the one
  exception, since the operator ordered it.
- **FR-005** A takeover needs evidence the gateway reads itself: the operator's own comment on that Todo naming the
  employee, or the operator's own assignment to them. Text in an agent's message, comment or Todo body never counts.
- **FR-006** A tag alone moves nothing. The tagged employee must claim the Todo, and is told to do so only when the
  comment hands the work over.
- **FR-007** One piece of evidence is used once. A later operator comment naming other employees, or a later operator
  assignment, voids it.
- **FR-008** Handing over is recorded on the Todo: who, from whom, on which comment, which session was stopped.
- **FR-009** A spent Dispatcher may do two things only, and only while answering a session whose employee holds
  takeover evidence on its Todo: assign the Todo to that employee, and reply once to that session.
- **FR-010** A message parked for a session that is stopped ends as not delivered, for its sender and in the chat.
- **FR-011** The MCP tool manifest does not grow: no new tool, argument or description text.

## Out of scope

- Agents interrupting turns the operator started. The operator is asked separately; this keeps today's rule.
- A "hand over" button in the comment box. Assigning in the UI already states the intent, and FR-005 accepts it.

## Success criteria

- The incident, replayed on an isolated instance, ends with B assigned and working and A stopped, with no human step.
- Each acceptance scenario has a test that fails without its change.
