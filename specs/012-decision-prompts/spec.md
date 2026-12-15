# Feature Specification: Decision Prompts

**Feature Branch**: `spec/decision-prompts`

**Created**: 2026-12-10

**Status**: Approved at the spec gate on 2026-12-14 (see Gate decisions); design concept A adopted

**Input**: When an agent needs a decision from the operator, the decision should be quick to
give. The agent posts a **decision prompt**: a question with two to four clickable options
and an optional free-text box, in its own session chat or in a Todo's comment thread. One
click or one short submission sends a structured answer back to the session that asked and
wakes it. It works in voice mode too.

## Problem

Today an agent that needs a decision writes a prose comment, tags `@operator`, and moves its
Todo to `blocked` with `needs_input`. The operator reads a paragraph, works out what the
choices are, and replies in prose. The agent then parses the prose. Nothing records that the
Todo is waiting on a *decision* (as opposed to any other reason to be blocked), what the
choices were, which one was taken, or by whom. In a session chat there is no structure at
all: the question is the last paragraph of a reply, and the answer is whatever is typed next.

The comparison with Orca (`docs/research/orca/README.md`, recommendation 11, and
`docs/research/orca/areas/work-orchestration.md`, "DAG / gates" and "Human in the loop")
calls this out: Orca's decision gates are objects that block a task until resolved, keep the
first answer and refuse a conflicting one. The research recommends borrowing that while
keeping the blocker comment as the visible surface. This spec does that, scoped to what was
asked: one question, a few options, one answer, delivered back.

### What existed before

A Todo approval subsystem (approval requests with options, decided by the operator, with
voice approval through Talk) was removed on 2026-10-01. It ran as a lifecycle of its own
beside `blocked`. Pending approvals were carried over into a comment plus a `needs_input`
block. This design does not bring that back: a decision on a Todo is a *kind of blocker
comment*, and the Todo uses the ordinary `blocked` status while it waits (Decision D1).

## Terms

- **Decision** (decision prompt): a question with options, asked by one session, posted to one
  place, answered at most once.
- **Asker**: the session that called the tool.
- **Target**: where the decision is posted. Either the asker's own **chat**, or a **Todo**
  comment thread.
- **Option**: a short label (and optional one-line detail). At most one option is marked
  **recommended**.
- **Other**: an optional free-text answer, allowed only when the asker enables it.
- **Answer**: the chosen option or the free text, with who answered, when, and through which
  surface (`chat`, `todo`, `needs-you`, `voice`).
- **States**: `open`, `answered`, `withdrawn`. A decision leaves `open` exactly once.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Answer a decision in a session chat with one click (Priority: P1)

An agent working in a chat with the operator reaches a choice it should not make alone. It
asks a decision with three options, one recommended. The chat shows a decision card: the
question, a short context line, three numbered option rows (the recommended one marked), and
an "Other" box. The operator clicks an option. The card turns resolved ("Answered: 2 · Affected
tenants first, by you, just now"), and the agent wakes with a structured answer and carries on.

**Why this priority**: it is the core loop, and it is the smallest slice that delivers value.

**Independent Test**: a sandbox with a fake engine. The session calls the tool with three
options and ends its turn. The chat shows the card. A click on option 2 records the answer,
the card shows it resolved, and the session starts a turn whose input carries the decision
id, option id and label. The card looks the same after a reload.

**Acceptance Scenarios**:

1. **Given** an agent asks a decision in its own chat, **When** the chat renders, **Then** the
   decision shows as a distinct card (not markdown), with the question, the context if given,
   one numbered row per option (1 to N, the number shown on screen), a "Recommended" mark on at
   most one, and a free-text box only if the asker allowed "Other".
2. **Given** an open decision, **When** the operator clicks an option, **Then** the answer is
   recorded with the operator as the answerer, the time and the surface; the card shows the
   chosen option and who answered and when, and its controls are gone; the asker receives a
   structured answer.
3. **Given** the asker is idle, **When** the answer is recorded, **Then** the asker is woken
   and starts a turn with the answer, exactly once.
4. **Given** the asker is mid-turn, **When** the answer is recorded, **Then** the answer reaches
   it the way an operator @mention reaches a running turn today (steered in where the engine
   supports it, otherwise queued as the next turn), and is never lost.
5. **Given** "Other" is allowed, **When** the operator submits free text instead, **Then** the
   answer carries the text and no option id.
6. **Given** the chat is on the phone layout, **When** the card renders, **Then** the options
   stack full-width with touch-sized targets and the free-text box fits without horizontal
   scroll.

---

### User Story 2 - Answer a decision on a Todo, and the Todo waits on the operator (Priority: P1)

An agent executing a Todo needs a product call. It asks a decision on that Todo. The decision
appears as a card in the Todo's comment thread, and the Todo moves to `blocked`, waiting on
the operator. It shows on the operator's Needs-you list with the card inline. The operator
answers from the Todo page or straight from Needs-you. The Todo leaves `blocked`, and the
agent wakes with the answer.

**Why this priority**: this is the flow the request replaces: prose blocker, prose answer.

**Independent Test**: the session executing a Todo asks a decision on it. The Todo is
`blocked` (`needs_input`), its block reason is the decision, and it appears on Needs-you
with the options clickable. Answering on Needs-you moves the Todo to `executing`, wakes the
asker with the answer, and both the Todo page and Needs-you show the decision resolved.

**Acceptance Scenarios**:

1. **Given** a session executing Todo T, **When** it asks a decision on T, **Then** a decision
   comment is added to T's thread, T moves to `blocked` with `needs_input`, the decision is
   recorded as T's blocker comment (the block-via-comment rule is met by the decision itself;
   the agent makes no separate comment or status call), and T's block reason reads as the
   question.
2. **Given** T is blocked on an open decision, **When** the operator opens Needs-you, **Then**
   T is listed with the decision card inline and its options answerable there.
3. **Given** T is blocked on an open decision, **When** the operator answers (from the Todo
   page or Needs-you), **Then** T moves out of `blocked` to `executing`, the asker is woken
   with the answer, and the card shows resolved in the thread and on Needs-you.
4. **Given** T is blocked on a decision, **When** a board, the Todo page or any desk shows
   T's blocker, **Then** it shows the decision (question and state), not raw comment text.
5. **Given** a Todo is blocked in the ordinary prose way (comment + `@operator`), **Then**
   nothing about it changes. Prose blocking stays for blockers that are not a choice.

---

### User Story 3 - The first answer wins (Priority: P1)

The operator has the chat open on a laptop and Needs-you open on the phone, and answers twice,
or two people answer at once. Only the first answer counts.

**Why this priority**: an agent that receives two different answers acts on the wrong one.

**Independent Test**: two answer requests race on one decision. Exactly one is recorded and
delivered; the other gets a refusal naming the recorded answer, its answerer and its time.
The asker is woken once.

**Acceptance Scenarios**:

1. **Given** an answered decision, **When** another answer arrives from any surface, **Then**
   it is refused with a clear message ("Already answered: 1 · Every tenant tonight, by …, at
   …") and nothing is delivered.
2. **Given** two answers arrive at the same moment, **Then** exactly one is recorded, and
   only that one is delivered.
3. **Given** a decision was withdrawn, **When** an answer arrives, **Then** it is refused with
   "This decision was withdrawn by the agent" (or "…closed with the Todo").
4. **Given** a client shows a stale open card, **When** its answer is refused, **Then** the card
   refreshes to the resolved state and shows the refusal text, naming the choice the operator
   tried ("Your choice, 3 · Wait for the regression test, was not sent").

---

### User Story 4 - Answer by voice (Priority: P2)

The operator is on a voice call with a session. The session asks a decision. The voice reads
it out briefly: the question and the numbered options, with the recommended one named. The
operator says "the second one" (or the option's name, or, if "Other" is allowed, an answer in
their own words). The voice confirms ("Send: option 2, Affected tenants first?"), and the
screen shows Yes / No / "Cancel, decide later" buttons. The operator says "yes" (or taps Yes)
and the answer is recorded and delivered exactly as a click would be, with surface `voice`.

**Why this priority**: it was asked for, but chat and Todo answering are useful without it.

**Independent Test**: a voice sandbox with the fake speech providers. The session asks a
decision during a call. The spoken output contains the question and the options. A spoken
"option two" yields a confirmation prompt; "yes" records the answer with surface `voice`; the
chat card shows it resolved; the session wakes with the answer. A spoken "no" at the
confirmation sends nothing and re-reads the options.

**Acceptance Scenarios**:

1. **Given** a voice call attached to session S, **When** S asks a decision (in its chat, or on
   a Todo), **Then** the voice reads out the question, then the options numbered, naming the
   recommended one ("I'd go with option 2, Affected tenants first."), then "Or say something
   else." when "Other" is allowed. The read-out is short: the context line is not read.
2. **Given** a decision was read out, **When** the operator's next utterance names an option
   by number ("two", "the second one", "option two") or by its label, **Then** the voice asks
   for confirmation naming that option, and sends nothing yet.
3. **Given** "Other" is allowed and the utterance matches no option, **Then** the voice
   confirms it as free text ("Send as your answer: '…'?"). If "Other" is not allowed, the
   voice says it did not match an option and reads the options again.
4. **Given** a confirmation is pending, **When** the operator says yes or taps Yes, **Then** the
   answer is recorded (surface `voice`) and delivered; **When** they say no or tap No, **Then**
   nothing is sent and the options are read again; **When** they say "cancel" or "later", or tap
   "Cancel, decide later", **Then** nothing is sent, the decision stays open, and the call
   returns to ordinary conversation.
5. **Given** a decision is waiting for a spoken answer, **When** it is answered elsewhere
   first, **Then** the voice says it was answered and by whom, and a pending confirmation is
   dropped.
6. **Given** any open decision in a call, **Then** no utterance is ever recorded as an answer
   without a "yes" (spoken, or a tap on Yes) to the confirmation for that exact option or
   text. A tap on Yes is the same act as a spoken yes (Gate decision G3).

---

### User Story 5 - Only someone allowed can answer (Priority: P1)

A board member without access to the Todo, or any member on a session chat, cannot answer.

**Why this priority**: an answer wakes an agent and directs work. It is an operator-level act.

**Independent Test**: a sandbox with auth on, an owner and two members. A member with no
grant on T's department gets 403/404 answering T's decision; an owner of T's department
board (D3) succeeds; no member can answer a chat decision.

**Acceptance Scenarios**:

1. **Given** a chat decision, **When** a member tries to answer it, **Then** it is refused.
   Members cannot chat with sessions today, so chat decisions are operator-only.
2. **Given** a Todo decision, **When** a member who is not an owner of the Todo's department
   board answers, **Then** it is refused and the decision stays open. A member who cannot see
   the Todo gets the same "not found" as for any other Todo route.
2a. **Given** a member who can see the Todo but may not answer, **When** the card renders,
   **Then** it shows the question and options read-only, with no answer controls, and says why
   in text ("Only the operator and owners of this board can answer"). The reason comes from
   the server with the decision (FR-024), not from client guesswork.
3. **Given** a department-scoped session, **When** it asks a decision on a Todo outside its
   department, **Then** it is refused as any other out-of-scope Todo write is.
4. **Given** a session, **When** it asks a decision on a Todo it neither owns nor executes,
   **Then** it is refused.
5. **Given** an agent session, **When** it tries to answer a decision, any decision, **Then**
   it is refused. Decisions are answered by people.

---

### User Story 6 - The agent withdraws a decision it no longer needs (Priority: P2)

The agent finds the answer itself, or the question is overtaken. It withdraws the open
decision. The card shows "Withdrawn by the agent", and a Todo that was blocked on it returns
to `executing`.

**Why this priority**: without it, a stale question sits on the operator's desk.

**Independent Test**: ask, withdraw, then try to answer: the answer is refused, the card shows
withdrawn everywhere, and the Todo is `executing` again.

**Acceptance Scenarios**:

1. **Given** an open decision, **When** its asker withdraws it, **Then** its state is
   `withdrawn`, every surface shows it so, and a Todo blocked on it moves to `executing`.
2. **Given** an open decision on Todo T, **When** T leaves `blocked` any other way (the
   operator moves it, closes it, or the agent moves it), **Then** the decision is withdrawn
   with that reason, and a later answer is refused.
3. **Given** session S asked a decision, **When** a different session tries to withdraw it,
   **Then** it is refused.

---

### Edge Cases

- **Asker gone.** The asker was deleted, or is otherwise unable to receive a message (error
  state, archived). For a **chat** decision the answer is refused with "The session that asked
  this is gone", and the card says so. For a **Todo** decision the answer is recorded and
  delivered to the Todo's owner instead, the way a Todo delegation is delivered today (its live
  session, or a new linked one) (D2). A session the operator merely *stopped* is not gone: a
  deliberate answer is delivered and resumes it, as a deliberate message does today.
- **Asker detached from the Todo** (session-detach on Todos): treated as gone for that
  decision, so the answer goes to the Todo's owner (D2).
- **One open decision per target.** A second ask on the same chat or the same Todo while one is
  open is refused, naming the open one, so the agent withdraws first. This keeps "what is the
  Todo waiting on" and "what is the voice reading" unambiguous.
- **Asking on a Todo that is not executing by the asker** (backlog, in_review, done, blocked by
  someone else): refused. The asker must be the session currently executing it (or its owner
  session for a Todo the asker owns and is working).
- **A plain reply in the thread.** The operator types an ordinary reply under a decision
  comment instead of using the card. It behaves as a reply does today (delivered to the
  asker); it does not answer the decision, and the Todo stays blocked. The card is the one
  way to answer.
- **Gateway restart** between recording and delivery: the answer is delivered once after boot,
  through the durable outbox, as other deliveries are.
- **Option labels**: 2 to 4 options; labels non-empty, distinct (case-insensitive), at most 80
  characters; detail at most 200; question at most 300; context at most 1,000. Over-long or
  duplicate input is refused with the limit named, never truncated.
- **Free text**: at most 2,000 characters; empty or whitespace is refused ("Write an answer, or
  pick an option"). The card keeps Send disabled until the box has text.
- **Free text when "Other" is off**: refused.
- **Transcript read-back**: when the agent (or a later agent) reads the transcript, a decision
  appears as plain text: the question, the numbered options with the recommended one marked,
  and the state (open, or the answer with who and when, or withdrawn).
- **Engines without the hundredfold MCP tools** cannot ask. Nothing changes for them.

## Requirements *(mandatory)*

### Functional Requirements

**Asking**

- **FR-001**: Agents MUST be able to ask a decision through one MCP tool with: a question; 2–4
  options, each a label and optional one-line detail; an optional index of the recommended
  option; whether "Other" free text is allowed (default: allowed); an optional short context;
  and an optional Todo id. With no Todo id the decision is posted to the asker's own chat.
- **FR-002**: The same tool MUST let the asker withdraw its own open decision by id.
- **FR-003**: The tool result MUST give the decision id and tell the agent to end its turn,
  because the answer will wake it.
- **FR-004**: Asking MUST be refused when: the caller is not a verified agent session; the
  input breaks a limit in Edge Cases; the target already has an open decision; the Todo is not
  executing by the caller (or is outside its department scope). Each refusal names the reason.

**Recording and rendering**

- **FR-005**: A decision MUST be stored durably with its asker, target, question, options,
  recommended index, "Other" flag, context, state, and, once resolved, the answer (option id or
  text), the answerer, time and surface, or the withdrawal reason and time.
- **FR-006**: In the asker's chat, a decision MUST render as a decision card, live (no reload)
  on every open client, and in the resolved state once answered or withdrawn. It MUST work on
  the phone layout (FR-016).
- **FR-007**: On a Todo, a decision MUST be a comment in the thread that renders as the same
  card. Every surface that shows the Todo's blocker (board card, Todo page, Needs-you) MUST
  show the decision's question and state.
- **FR-008**: A Todo decision asked from session S MUST also appear in S's chat as a card
  (the agent's own action), answerable there too. One decision, one answer, all surfaces.

**Answering**

- **FR-009**: The operator MUST be able to answer an open decision with one click on an option,
  or by submitting free text when allowed, from any surface where it shows.
- **FR-010**: The first answer MUST win. Recording MUST be atomic: a later or concurrent answer
  is refused with the recorded answer, answerer and time, and causes no delivery.
- **FR-011**: A recorded answer MUST be delivered to the asker as a structured message (decision
  id, option id and label, or text; answerer; surface) through the durable outbox, waking the
  asker if idle and reaching a running turn as an operator @mention does. Delivery happens once.
- **FR-012**: An answer to a **chat** decision whose asker is gone (Edge Cases) MUST be refused
  with a clear message. An answer to a **Todo** decision whose asker is gone MUST be recorded
  and delivered to the Todo's owner (D2).
- **FR-013**: Agent sessions MUST NOT be able to answer decisions.

**Todo lifecycle (wraps the blocked flow, D1)**

- **FR-014**: Asking on a Todo MUST, in one step, add the decision comment and move the Todo to
  `blocked` with `needs_input`, the decision comment recorded as the blocker comment and the
  addressee `@operator`. While open, the Todo is on the operator's desk (Needs-you) as waiting
  on a decision. The decision card shows where waiting Todos already appear (the Needs-you /
  Attention list, in its Blocked group); no new Needs-you tab or destination is added (G2).
- **FR-015**: Answering MUST move the Todo from `blocked` to `executing` and deliver the answer.
  Withdrawing MUST move it to `executing`. Any other move out of `blocked` (or a close) MUST
  withdraw the open decision with that reason.

**Phone and voice**

- **FR-016**: On the phone layout, decision cards MUST stack options full-width with
  touch-sized targets, keep the free-text box usable with the on-screen keyboard, and never
  cause horizontal scroll.
- **FR-016a**: Every new UI surface (the decision card in chat and in the Todo thread, its
  resolved state, its rows on the board card, Todo page and Needs-you, and the voice
  confirmation) MUST follow the Hero design on main: `docs/design/hero-theme/` (`CONTRACT.md`,
  where the v4.1 section wins; `mockups/site`) and `specs/014-hero-ui/`, and MUST match
  **concept A, stacked rows**, in `concepts/` (G1): full-width numbered option rows with the
  detail under each label and a Recommended chip; the card header names the asker, the time
  and the state chip; one reminder line ("The first answer counts."). It MUST use
  Hero tokens and the shared primitives only (the one dialog, popover, menu and tab system;
  any new destination is a tab), no raw colours and no `.glass-*` classes, and MUST show state
  (open, answered, withdrawn, recommended) in text as well as colour.
  The card MUST also follow the Threads rules in `specs/016-threads-conversations/spec.md`: no
  box inside a box, no side stripe, header bands, hairline rows. Concept A is the content; the
  frame around it is the thread's own. In chat the card takes the exchange card's frame (same
  border, surface, radius, shadow, header band, column width and edges), with the asker, state
  and time in the band and no chevron, since a decision never collapses. On a Todo the decision
  is the body of its comment card, not a card within it: the comment's header band is its
  header, the state chip and the "Blocks <Todo> until answered" line are the first line of the
  body, the option rows run edge to edge with hairlines, and it has no ground, border or radius
  of its own. Attachments, actions and the replies footer work as on any comment. Wording,
  states, option order and the wire format are unchanged.
- **FR-017**: In a voice call attached to session S, an open decision asked by S MUST be read
  out briefly (question, numbered options, the recommended one named as "I'd go with option N,
  <label>.", "Or say something else." when allowed), when it is asked and again on request
  ("read the options").
- **FR-018**: The next utterance after a read-out MUST be matched to an option (by number or by
  label) or, when allowed, taken as free text, and MUST be confirmed by voice before anything
  is sent. Yes sends; no re-reads; cancel or later leaves the decision open and returns to
  normal conversation. The voice screen MUST also show Yes, No and "Cancel, decide later"
  buttons for the pending confirmation (touch targets of at least 44px); a tap is the same act
  as the spoken word (G3). An utterance taken as an answer is never also delivered as a chat
  turn.
- **FR-019**: A voice answer MUST be recorded and delivered exactly as a click is, with surface
  `voice`, and the call MUST say so when the decision is resolved elsewhere mid-flow.

**Permissions and scope**

- **FR-020**: Chat decisions MUST be answerable by the operator only.
- **FR-021**: Todo decisions MUST be answerable by the operator and by members with the
  `owner` role on the Todo's department board (D3); everyone else is refused.
- **FR-022**: Department-scoped sessions MUST only ask on Todos within their scope; every new
  route MUST be classified in the department-scope route tables.

- **FR-024**: Every decision the server returns MUST carry, for the reader, whether they may
  answer it and, when not, a short reason to show ("Only the operator can answer chat
  decisions", "Only the operator and owners of this board can answer"). Clients render
  answer controls only when the server says the reader may answer.
- **FR-025**: Options MUST be numbered 1 to N on every surface, and the number MUST be the one
  voice reads and matches (G4). Answer text everywhere reads "<n> · <label>".
- **FR-026**: Where the Todo's status is shown with a decision open, it MUST read "Blocked ·
  Waiting on you" for the reader who may answer, and "Blocked · Waiting on the operator" for
  a reader who may not; text, not only colour.

**Out of this release (see Gate decisions)**

- **FR-023**: No Telegram or push buttons, no multi-select, no editing after asking, no
  expiry timer. Withdraw-and-re-ask replaces editing.

### Key Entities

- **Decision**: id; asker session (and its employee); target (chat, or Todo id plus comment id);
  question; options (id, label, detail); recommended option; allow-other flag; context; state
  (`open`, `answered`, `withdrawn`); answer (option id or text, answerer, time, surface);
  withdrawal (reason, time); created time.
- **Decision comment**: an ordinary Todo comment linked to one decision, so threads, blockers
  and Needs-you can render it as a card and older clients still see readable text.
- **Decision answer delivery**: one outbox delivery per answered decision, to the asker.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The operator answers a decision with one action (one click, or one submit, or
  "two" + "yes" by voice) and no typing in the click case.
- **SC-002**: The asking session starts its answer turn within 5 seconds of the answer when it
  was idle (sandbox, fake engine).
- **SC-003**: Under 50 concurrent answer attempts on one decision, exactly one is recorded and
  exactly one delivery reaches the asker.
- **SC-004**: Every surface (chat, Todo thread, Needs-you, phone layout, voice) shows the
  resolved state within 2 seconds of the answer, without reload.
- **SC-005**: A member without the grant, and every agent session, is refused on every answer
  path, as verified live in the sandbox.
- **SC-006**: The new tool adds no more than 180 tokens to the MCP manifest of the largest
  wrapper, measured by the manifest budget test.
- **SC-007**: Every new surface, at desktop 1440x900 and phone 390x844, in light and dark,
  shows zero AA contrast failures and no clipped or overflowing text.

## Gate decisions

Approved by the operator at the spec gate on 2026-12-14, with design concept A. Each item below
was the recommendation and is now the decision; D2 deliberately departs from the original
request (refuse) for Todo decisions only.

- **G1 — Design: concept A, stacked rows** (`concepts/README.md`, renders attached to the pull
  request). Concepts B and C are not built.
- **G2 — No separate Needs-you tab.** Decision cards show where waiting Todos already appear.
- **G3 — Voice confirmation offers tap Yes / No / "Cancel, decide later"** as well as the spoken
  answer; a tap is the same act as the word.
- **G4 — Options are numbered 1 to N**, not lettered, so a spoken "two" matches the screen.

- **D1 — How decisions relate to `blocked` + `needs_input` + `@operator`: wrap.**
  A Todo decision *is* the blocker comment of an ordinary `needs_input` block addressed to
  `@operator`; the gateway does the comment and the move in one step and undoes the block on
  answer or withdrawal. Everything that already understands `blocked` (Needs-you, recovery,
  quiet-watch, the board, the reconciler) keeps working, and prose blocking stays for
  blockers that are not a choice. *Replace* would force every block into options. *Alongside*
  (a separate waiting state) is what the removed approvals subsystem was, and it would need
  every reader of `blocked` taught a second state.
- **D2 — A Todo decision whose asker is gone: deliver to the Todo, not refuse.**
  The request says refuse. For a chat decision that stands: there is nobody else to tell. A
  Todo outlives its sessions, though: if the asker is gone, the answer is recorded and the
  Todo's owner gets it the way a Todo delegation is delivered today (its live session, or a new
  linked one). Refusing would leave the operator unable to unblock the Todo except by prose.
- **D3 — Which members may answer a Todo decision: owners of the Todo's department board
  (board role `owner`), plus the operator.** Members' comments today wake nobody; an
  answer wakes an agent and directs work, so it should need more than the collaborator role
  that lets a member comment.
- **D4 — Voice confirmation: always confirm**, including for a clearly spoken
  option number. Speech recognition errors on short words are common, and an answer cannot be
  taken back.
- **D5 — Withdraw in this release, no expiry.** The asker can withdraw; a Todo that
  leaves `blocked` withdraws its decision. A timer expiry has no consumer yet (Constitution V).
- **D6 — Telegram and push buttons: a later phase**, not in this release. No
  connector supports buttons today; it would be new connector work on its own.
- **D7 — Out: multi-select and editing after asking.** Withdraw and re-ask covers editing;
  multi-select has no consumer yet.

## Assumptions

- The removed approvals subsystem's tables stay inert; nothing here reads or writes them.
- The asker's own chat means the session's transcript, shown wherever that chat is open. Members
  cannot see session chats, so there is no member surface for chat decisions.
- Voice reads decisions asked by the session the call is attached to, wherever they are posted.
  Decisions asked by other sessions are not read into a call.
- Option matching in voice is deterministic (numbers, ordinals, labels), not a model call.
- The fake engine, the sandbox scripts and the fake speech providers are enough for the live
  demo; the native shell uses the same voice socket, so the phone layout check is the web
  phone layout plus the Android shell if it builds on the host.
- Once this ships, later Spec Kit gates can be asked through it.
- The concepts mock the chat, the Todo thread, Needs-you, the member view, phone chat and Todo,
  and voice. The decision's row on the board card and the Todo page's block reason are not
  mocked; they reuse concept A's card header (asker, state chip, question) and are checked
  against SC-007 like every other new surface.
- No new chat-list or tab status for "waiting on a decision" in this release: the card arrives
  as a message, so the existing unread marks cover it.
