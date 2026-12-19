# Implementation Plan: Interrupt, Takeover and Message Fate

**Spec**: [spec.md](./spec.md) | Verified against `origin/main` `bcf969a60`.

## What exists

Paths under `packages/hundredfold/src/` unless prefixed `web/` (`packages/web/src/`).

| `path:line` | What it is | Use |
| --- | --- | --- |
| `gateway/lateral-interrupt.ts:40`, `:54` | `mayCutRunningTurn`, `interruptForLateralSend` | Becomes the delivery ladder (D1) |
| `gateway/message-interrupt.ts:82` | `runningTurnAction`: `steer` or `promote` for the operator's mention | Precedent: reach a turn without ending it |
| `sessions/steered-deliveries.ts:29` | `registerSteeredDelivery`: settles a row by how its steer ended | Reused as is for agent sends |
| `engines/claude-interactive.ts:4075`, `:4335` | `canSteer`, `interruptAtToolBoundary`; both refuse `entry.remote` | D2 |
| `engines/claude-interactive.ts:4246` | `performSoftInterrupt`: presses Esc with no remote check | Evidence that a remote TUI takes Esc through its PTY |
| `engines/opencode-v2-turn.ts:199`, `engines/opencode.ts:180` | 2.x `canSteer`; boundary cut on 1.x and 2.x servers | Reused |
| `sessions/turn-requester.ts:43`, `:73` | `recordTurnRequester`, `noticeTargetSessionId` | Who hears a turn's end; D1 carries it over a cut |
| `sessions/turn/superseded.ts:20` | `supersedeRunningTurn`: a cut turn settles silently | Why a cut needs the carry |
| `gateway/web-session-dispatch.ts:138` | Where a starting turn records its requester | D1 reads the carry here |
| `sessions/queued-send-supersede.ts` | `withdrawOwnSend`, `foldParkedLateralSends` | D1: too late once steered; fold before steering |
| `gateway/work-item-authority.ts:108`, `:215`, `:230` | Owner/manager/root check; the spent Dispatcher and its refusal | D3, D4 |
| `gateway/api.ts:3284` | `explicitSelfClaim` in the assign route | D3's entry point |
| `gateway/todo-session-tags.ts:50` | `authorIsOperator` | The evidence check; not re-implemented |
| `work-items/mentions.ts:19` | `parseMentions`: skips code spans | Same |
| `work-items/todo-detachments.ts` | Spec 011's detach transaction: link, claim, run, briefs, evidence floor | D3 ends A's hold on the Todo with it |
| `work-items/reconcile.ts:123` | Newest attempt `interrupted` means `blocked` | Why the detach (with its floor) commits before the stop |
| `gateway/todo-self-start.ts:44` | `linkSelfStartedTodo`: relinks a consulted assignee as executor | D3 links B with it |
| `gateway/session-stop.ts:119` | `stopSession`: kills at once | D3 waits for the boundary first |
| `gateway/todo-comment-routing.ts:83` | `mentionPrompt`: "you are being consulted" | D3: says how to take over |
| `gateway/system-employees.ts:52` | "After the hand-off" | D4 |
| `sessions/queue-stop.ts:31` | Rows a stop drops; nobody is told | D5 |
| `gateway/lateral-send-watch.ts:95`, `:297` | `judgeTargetTurn`; reports stalls to the sender after 5 minutes | D5 reuses its outbox shape, and the sweep must not report twice |
| `mcp/session-tools.ts:214` | `interruptRefusal`: the sender's wording | D5 |
| `web/components/chat/use-session-queue.ts`, `exchange-card.tsx:37` | Queue rows by bubble; the card's "Waiting" | D5: internal rows never reach the chat, so it guesses |
| `mcp/__tests__/tool-manifest-budget.test.ts:11` | Manifest ceiling; the Pi wrapper is exactly at it | FR-011 |

Rejected: a new MCP tool or argument (no tokens left; `assign_work_item` and `send_to_session` already say it);
deciding "takeover" from keywords in the gateway (a phrase list misses real orders and fires on questions);
letting the Dispatcher alone carry takeovers (it fails whenever no Dispatcher exists).

## Design

### D1. The delivery ladder

For an agent send with `interrupt: true`, after today's guards (compaction, paused queue, no turn running):

1. Operator-started turn: not reached. The message waits (`operator-turn`).
2. The sender is who the turn reports to: cut at the boundary, as today.
3. Anyone else, and the engine can steer: hand the message to the running turn. The turn goes on, so its notice goes
   where it always would. The sender's earlier parked messages are folded in first, in send order.
4. Anyone else, and it cannot steer but can stop at a boundary: cut, **carrying the notice**. The turn that replaces it
   reports to whoever the cut turn reported to, not to the sender.
5. Neither: the row moves behind no other agent message of its lane and waits. The sender is told which.

Steering is preferred for strangers because nothing is lost: no answer is cut off, and FR-002 holds by construction.

**The carry.** Inside `beforeAbort`, in the same transaction as the fold, write to the target's transport meta
`carriedNotice = { queueItemId, requester }`, where `requester` is the cut turn's recorded requester or null for the usual
parent. When the turn for `queueItemId` starts, that record replaces `recordTurnRequester`'s reading of the sender, and
is cleared. A null is recorded explicitly, so the sender is not picked up by default. If that row never starts
(cancelled, stopped, dropped), the waiter gets a "turn was interrupted and not resumed" notice through the outbox. The engine
prompt of that row says which session still waits for the interrupted work, and to carry on with it unless told to stop.

**Steer details.** A row handed to a steer can no longer be withdrawn: `supersedes` answers `too-late` while one is in
flight. Duplicate sends act on the row already there. The sender waits up to `LATERAL_INTERRUPT_WAIT_MS` for the
outcome; past it the answer is "waiting for the running tool call".

### D2. Remote Claude sessions

`canSteer` and `interruptAtToolBoundary` refuse a remote turn. Steering needs the transcript to confirm the message was
taken in, and a remote one is not readable here. A boundary cut needs only the hooks, which a remote turn relays, and Esc,
which its PTY takes. So the cut is enabled for remote turns, and D1 step 4 serves them.

The risk is the race between Esc and a `PreToolUse` in flight over the relay. The builder must first establish, against
the real CLI over loopback SSH, whether the relayed `PreToolUse` hook holds the tool until the gateway has answered.
If it does, the gateway refuses the cut while one is unanswered, and answers none between the check and the key. If it
does not, the builder stops and reports; no cut ships that can land inside a call.

### D3. Takeover: `gateway/todo-takeover.ts` (new)

`takeoverEvidence(item, employee)` returns the operator's order, or why there is none:

- the newest operator comment on this Todo that names any rostered employee must name this one (`authorIsOperator`,
  `parseMentions`, not deleted), and be newer than the last operator assignment and the last takeover; or
- the Todo's latest assignment was the operator's own, to this employee.

`takeOver(context, { item, employee, session, evidence })` runs when a session of `employee` calls `assign_work_item`
naming its own employee and evidence exists. It is authorised as the operator's act, so the sub-task standing check passes;
department, privacy, scope and reach refusals stay. In one synchronous step:

1. re-read the evidence and mark it used (a `takeover` detail on the assignment event);
2. assign to `employee`;
3. detach every other live execution session from the Todo with spec 011's transaction (actor: the operator's comment);
4. link the caller as `execute`, open its run, take the claim;
5. mark the old sessions stopped and withdraw their parked rows, so nothing starts a new turn in them;
6. post one system comment, and tell whoever the old turn reported to that the work was handed over.

Then, per old session, cut at the tool boundary, and end its engine with `stopSession`. A call still running is not cut:
the stop stays armed, the answer tells B that A is finishing one call and not to edit shared files yet, and B gets one
message when A has stopped. An engine with no boundary (OpenCode `run` mode) is stopped at once, and the answer says so.
The old session's open sub-Todos now wake B, which owns the parent.

When the operator assigned B in the UI while A was still working, B's `assign_work_item` to itself runs steps 3 to 6.

`mentionPrompt`, for an operator's comment naming an employee who is not the assignee, gains: if the comment tells you to take the
Todo over, call `assign_work_item` with yourself before any other work; if it only asks something, answer it. The 403 on
the assign route names the evidence it looked for.

### D4. Dispatcher

`isSpentDispatcher` keeps refusing everything, with one exception judged from the turn it is in: the turn's requester R is a
session whose employee has evidence on this Todo, unused or used in this same turn. Then the Dispatcher may call
`assign_work_item` for R's employee (runs `takeOver` with R as the session) and send one message, to R only. The persona gets
one paragraph. Every other path in `dispatcher-post-handoff.test.ts` stays refused.

When a session without evidence messages a spent Dispatcher, the sender's receipt says the Dispatcher is finished with that
Todo and will not answer, and names the assignee. The message is not delivered.

### D5. Message fate

One vocabulary, in `packages/gateway-events`, for the send response, the queue list and the chat:

```ts
type WaitReason = "turn" | "tool-call" | "operator-turn" | "compaction" | "queue-paused"
  | "usage-limit" | "terminal-turn" | "messages-ahead";
type MessageFate =
  | { state: "read" }
  | { state: "waiting"; reason: WaitReason; ahead?: number; interrupt?: "armed" | "unsupported" | "operator-turn" }
  | { state: "not-delivered"; reason: "session-stopped" | "withdrawn" | "cannot-run" };
```

- One function, `waitReasonFor(target, row)`, computes the reason when asked. Nothing is stored, so it cannot go stale.
- `send_to_session` returns `fate`, and a sentence saying what the sender can do. Refusals keep their HTTP status and
  gain the same second half. The old `status` and `interrupt` fields stay.
- The queue route lists agent rows in a separate read-only field, so the chat labels their cards from the server's
  answer. Operator controls (edit, cancel, send now) never see them.
- A stop gives each agent sender one outbox notice naming its messages. Bubbles of withdrawn sends go, as today; a
  delivery-owned row (a Todo comment, a callback) keeps its bubble, marked not delivered, and a rebuilt session's
  transcript leaves it out. First find why the incident's chat kept "waiting" after the stop, with a red test.
- The sweep in `lateral-send-watch.ts` must not report the same loss again.

## Constitution check

- **Footprint**: rung 1. No tool, argument or description changes; the manifest hash test must stay green untouched.
- **No speculative infrastructure**: each new field has a reader in this change.
- **Evidence**: every part starts from a red test on the line it changes.
