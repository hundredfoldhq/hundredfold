# Research: Decision Prompts

The hard calls, settled before any code is written. Each has the decision, why, and what was
rejected.

## R1. Where the decision lives

**Decision**: a row in a new additive table, `decisions`, in the gateway database. The table is
created lazily by `decisions/store.ts`, the way `work_item_comment_meta` is. A Todo decision also
has an ordinary comment row, linked from `decisions.comment_id`.

**Why**: the one database holds sessions, the outbox and Todos (`shared/db.ts:199`, a single
`registry.db`), so the answer, the Todo move and the delivery claim can commit together.

**Rejected**:
- *Columns on `work_item_comments`*: the boot verifier compares that table byte for byte.
- *State only inside the chat block*: a block is per session, and a Todo decision shows on
  several surfaces. It would have no atomic first-answer-wins.
- *The retired approvals tables*: D1 rules out a parallel lifecycle, and they stay inert.

## R2. First answer wins

**Decision**: `UPDATE decisions SET state='answered', … WHERE id = ? AND state = 'open'`, in a
`db.transaction`. `changes === 1` wins. Inside the same transaction:
- the Todo moves `blocked → executing` through `transition()`, with the decision as the reason;
- the outbox row is claimed with `claimSessionDelivery`.

After commit, `deliverClaimedSessionDelivery` sends the row. A loser reads the row back and gets
409 with the recorded answer.

**Why**: SQLite serialises writers, so the conditional update is the lock. Claiming in the same
transaction means a crash after commit is replayed by the outbox at boot (Edge Cases: restart).

**Rejected**: an in-memory lock, which a second process or a restart defeats; a status check
before the write, which is a race.

## R3. Delivering the answer without touching the outbox schema

**Decision**: the delivery kind is `decision-answer`, with source attempt `decision:<id>` (once
only), `reachRunningTurn: true`, and `payload.block` = the card's resolved patch.
- A Todo decision is delivered with source kind `work-item` and source id = the Todo id, through
  the same identity `deliverIntoSessionOutcome` builds.
- A chat decision is delivered with source kind `session` and source id = the asker's own id.

**Why**: the outbox `CHECK` (`sessions/migrate.ts:167`) already allows both kinds; changing it
means rebuilding the table on every install. `reachRunningTurn` gives the answer the operator's
@mention behaviour (spec US1 AS4): the answer *is* the operator's act.

**Detached or gone asker**: a chat decision is refused with 410. A Todo decision is recorded and
then delivered to the Todo's owner (D2): the assignee's live session (`owningEmployeeSession`),
else `wakeEmployeeOnTodo`, else `wakeRootOnTodo`. `decision-answer` is deliberately absent from
the detachment table (`sessions/detachments.ts:302`), because the gone check already sent it
elsewhere.

## R4. The Todo lifecycle (D1)

**Ask on a Todo**, in one transaction:
1. Check the caller: the verified session that is executing the Todo. This is the same authority
   that lets it move that Todo to `blocked` on its own.
2. Check that there is no open decision on the target.
3. Insert the comment. It is authored as the asker's employee with the session meta, and its body
   is the plain-text fallback (R6).
4. Insert the decision.
5. Call `transition(id, 'blocked', actor, { blockKind: 'needs_input', stopCause: { unblockHint:
   { what: <question>, who: '@operator' } } })`, with the detail `blockerCommentId` set to the
   comment. That is the event shape the status route writes (`gateway/api.ts:2877`), so
   `blockReasonOf`, Needs-you, recovery and quiet-watch read it unchanged.

**Answer or withdraw**: `transition(id, 'executing', …, { decision: <id> })`. The `decision`
option marks the move as the decision's own.

**The withdraw hook** goes at `work-items/transitions.ts:250`, inside the transaction. A Todo
leaving `blocked` without `opts.decision` (moved by the operator, or closed) withdraws its open
decision, with reason `todo-moved` or `todo-closed`, and patches the card.

**Rejected**: *replace* (every block forced into options); *alongside* (a second waiting state
every reader of `blocked` must learn).

## R5. Who may answer (D3, FR-013, FR-020, FR-021, FR-024)

- The **operator** (bearer token or operator account) may answer every decision.
- A **member** may answer only on `POST /api/member/decisions/:id/answer`, only a Todo decision,
  and only with board role `owner` on the Todo's board (`requireBoardRole(…, "owner")`). A Todo
  they cannot read answers 404, like every member Todo route.
- **Any session caller** (a verified agent) is refused with 403 `decision_agents_cannot_answer`,
  whatever its scope.
- The server computes `viewer: { canAnswer, reason }` per reader on every decision it returns.
  Clients draw answer controls only when `canAnswer` is true.

## R6. Text the transcript and older clients see

`decisions/text.ts` builds one plain-text rendering, used in three places:
- the chat block's fallback (`blockFallbackText`);
- the decision comment's stored body;
- the answer delivery's `message`.

The rendering is: question; the numbered options with "(recommended)"; whether Other is allowed;
then the state, "Answered: 2 · <label>, by the operator, at <time>" or "Withdrawn: <reason>".
Agents reading a transcript see it in that form (spec Edge Cases: transcript read-back).

## R7. Voice

**The server owns it; the client only shows buttons.** `voice/attachment.ts` already sees every
`session:delta` for the attached session, and `onDelta` ignores blocks. It gains a case: a
`decision` block put with state `open` sets the call's pending decision and speaks the read-out
(R6's voice variant: question, numbered labels, "I'd go with option N, <label>.", "Or say
something else."). It is spoken through the same speech path as reply text, so barge-in and
cues behave as usual.

`voice/dispatcher.ts:92` checks the pending decision before an utterance becomes a delivery:
- `voice/decision-voice.ts` matches the utterance deterministically: numbers and ordinals ("two",
  "the second one", "option two"), then labels case-folded, then free text when Other is on.
- A match moves the call to `confirm` and speaks the question back.
- yes answers with surface `voice`; no re-reads; cancel or later clears the pending decision.
- An utterance taken this way never reaches `deliverVoiceMessage`.

Each phase change is sent to the client as a `decision` server frame, which shows Yes, No and
"Cancel, decide later". A tap sends a `decision_reply` client frame, which the server handles
exactly like the spoken word (G3). A patch to `answered` or `withdrawn` arriving while the call
is pending says so and clears the pending decision (FR-019).

**Rejected**: matching in the web client, where the native shell would need a second copy; a
model call for matching, which is not deterministic (spec Assumptions).

## R8. One tool, small

`ask_decision {question, options[{label, detail?}], recommended?, other?, context?, todo?,
withdraw?}`. Given `withdraw`, it withdraws that decision and ignores the rest. The description is
one line. The tool result's hint is "End your turn; the answer wakes you." The token cost is
measured in the budget test and capped by SC-006.
