# Tasks: Interrupt, Takeover and Message Fate

Each part has its own branch from `feat/session-interrupt-takeover`, and a pull request into it. The feature PR goes to
`main` once, after the whole is integrated, replayed and reviewed.

Every part: write the red test first; run only the touched test files while iterating, with `--maxWorkers=4`; run the package suite once at the
end; no ids, names or paths of any private instance in code, tests, commits or PR text. `gateway/api.ts` is at its size
baseline, so new logic goes in its own module and `api.ts` only calls it.

## Part 0: shared contract (blocks A, C and D)

- [ ] T001 `MessageFate` and `WaitReason` in `packages/gateway-events`, with a guard for the wire and its test.

## Part A: the ladder (D1)

Owns `gateway/lateral-interrupt.ts`, `sessions/turn-requester.ts`, `sessions/queued-send-supersede.ts`, and the interrupt calls in the message route.

- [ ] T010 Red: an unrelated sender on a steerable engine. The turn is not cut, the message is read, the waiter gets one notice, the sender none.
- [ ] T011 Ladder steps 1 to 5; a duplicate send; `supersedes` during a steer; two senders at once.
- [ ] T012 The carry: waiter is the parent; waiter is an earlier requester; nobody waits; a restart between cut and start; the row cancelled or stopped before it starts; two cuts in a row.
- [ ] T013 Real OpenCode 2.x run with a mock model: a chain of calls, every start has its done, the message answered before the next call.

## Part B: remote Claude (D2)

Owns `engines/claude-interactive.ts`.

- [ ] T020 Establish the hook ordering against the real CLI over loopback SSH. Record the method and result in `research.md`. Stop and report if it does not hold.
- [ ] T021 Boundary cut for remote turns, with the unanswered-`PreToolUse` guard; unit tests and the live test.

## Part C: takeover and Dispatcher (D3, D4)

Owns `gateway/todo-takeover.ts`, `gateway/work-item-authority.ts`, `gateway/system-employees.ts`, `gateway/todo-comment-routing.ts`, and the assign route.

- [ ] T030 Evidence: each clause of D3; an agent quoting the operator; a Todo body; a deleted comment; a mention in a code span; a later comment naming someone else; reuse; another Todo's comment.
- [ ] T031 `takeOver` steps 1 to 6: the Todo stays `executing` through reconcile and recovery; one live execution session; the old session's parked rows gone; two claims at once; a reviewer's or consultant's session untouched.
- [ ] T032 The boundary stop: idle, between calls, mid-call (armed, then B told), operator-started turn, engine without a boundary.
- [ ] T033 Mention prompt and the 403 text. A plain question moves nothing.
- [ ] T034 Dispatcher exception and persona; every existing post-hand-off refusal still holds; the receipt for a sender without evidence.

## Part D: message fate (D5)

Owns `mcp/session-tools.ts`, `sessions/queue-stop.ts`, `gateway/lateral-send-watch.ts`, the queue route, and the web chat. Starts with the stop and the chat; the sender's wording is finished after Part A lands.

- [ ] T040 Red: the bubble that stays "waiting" after a stop. Fix the cause.
- [ ] T041 `waitReasonFor`, one test per reason; the queue route's agent rows.
- [ ] T042 Notice to each sender on a stop: once per sender, none to a stopped sender, no second report from the sweep, and none after a restart.
- [ ] T043 Send response and wording for every fate, manifest hash unchanged.
- [ ] T044 Chat cards: waiting with its reason, read, not delivered. Before and after captures, light and dark, desktop and narrow.

## Part E: integration

- [ ] T050 Merge A to D; full suite, typecheck, lint and build once.
- [ ] T051 Replay the incident on an isolated instance (own port and home): Dispatch, A mid-turn, the operator's comment, B takes over. Repeat through the Dispatcher, and with a question instead of an order. Screenshots of each chat state on the PR.
- [ ] T052 Docs: `docs/engines-opencode.md`, `docs/session-statuses.md`, `template/docs/org.md`, and the changelog if the release process wants an entry.
