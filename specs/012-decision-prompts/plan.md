# Implementation Plan: Decision Prompts

**Branch**: `spec/decision-prompts` | **Date**: 2026-12-14 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/012-decision-prompts/spec.md`, as approved at the gate
(D1–D7, G1–G4).

## What exists (Principle VII)

Verified against the tree at `origin/main` `b9ff4c86e`. Paths are under `packages/hundredfold/src/`
unless they start with `web/` (`packages/web/src/`) or `events/` (`packages/gateway-events/src/`).

| `path:line` | What it is | Use |
| --- | --- | --- |
| `mcp/__tests__/tool-manifest-budget.test.ts:11` | `MAX_MANIFEST_TOKENS = 4760` | Raised by the tool's measured cost (SC-006: at most 180) |
| `mcp/__tests__/tool-manifest-budget.test.ts:366`, `:367`, `:368` | Attested rpc 4356, **pi 4760**, openai 4502 | Pi sits exactly at the ceiling: zero headroom, so the ceiling moves with the tool |
| `mcp/__tests__/tool-manifest-budget.test.ts:435` | `expect(tools).toHaveLength(53)` | Becomes 54 |
| `mcp/__tests__/tool-manifest-expectations.ts:10`, `:66` | The tool-name list and required-args map | `ask_decision` joins both |
| `mcp/server.ts:117`–`:128` | The belt: `buildSessionTools`, `buildWorkItemTools`, `buildVoiceTools` … | `buildDecisionTools` joins it |
| `mcp/work-item-tools.ts:523` | `comment_work_item`: terse description, JSON schema, `gatewayRequest` to a route | The shape the new tool copies |
| `mcp/voice-tools.ts:13` | `end_voice_call`: a tool with no id argument, the gateway takes the caller | Precedent for "the caller is the asker" |
| `gateway/api.ts:595` | `resolveWorkItemCaller` (operator, member, or verified session) | Caller for ask, withdraw, answer |
| `gateway/api.ts:686` | `resolveScopedWriteCallerIdentity` | Verified-session check for ask and withdraw |
| `gateway/api.ts:742`, `:788` | `verifiedActivityTarget`: a block written into the *caller's own* chat | Rejected for the answer path (it trusts the session header); used as the model for ask |
| `gateway/chat-activity.ts:87` | `persistAndEmitActivityBlock`: `applyBlock` + `session:delta {type:"block"}` | How the card is put into, and patched in, the asker's chat |
| `shared/types.ts:14` | `ChatBlockType` union | Adds `"decision"` |
| `shared/blocks.ts:11`, `:184`, `:258` | `BLOCK_TYPES`, `validateBlockEnvelope`, `blockFallbackText` | Accept `decision`; its fallback is the transcript read-back text |
| `sessions/registry.ts:2668` | `applyBlockEnvelope` | Persists put/patch |
| `sessions/registry.ts:3262` | A delivery's `payload.block` is applied to the target's chat as it is accepted | The answer delivery carries the card's resolved patch |
| `sessions/migrate.ts:167` | `callback_deliveries.source_kind CHECK IN ('session','workflow-run','heartbeat','work-item')` | **No change**: chat answers use `session`, Todo answers `work-item` |
| `sessions/registry.ts:3016`, `:3219`, `:3005` | `claimSessionDelivery`, `acceptSessionDelivery`, `isTodoDetachedRefusal` | The once-only outbox claim |
| `sessions/callbacks.ts:606` | `deliverClaimedSessionDelivery` | Sends the claimed row after commit |
| `gateway/todo-employee-session.ts:60` | `deliverIntoSessionOutcome` (`source_kind: "work-item"`, `reachRunningTurn`) | Todo-decision delivery |
| `gateway/todo-employee-session.ts:233`, `:240` | `wakeEmployeeOnTodo`, `wakeRootOnTodo` | D2: a Todo decision whose asker is gone goes to the Todo's owner |
| `work-items/todo-owner-session.ts:64` | `owningEmployeeSession` | Finds that owner's live session |
| `gateway/todo-comment-routing.ts:157`, `:166`, `:170` | `wakeTarget`; kind `todo-mention`; `reachRunningTurn` only when the operator wrote it | The answer is the operator's act, so `decision-answer` always reaches a running turn |
| `gateway/message-interrupt.ts:91` | `reachRunningTurn` → steer or run next, never cut | Unchanged; the new kind just sets the flag |
| `sessions/detachments.ts:243`, `:302` | `detachedTodoSourceFor`; the Todo kinds a detachment silences | `decision-answer` is **not** added: a detached asker is "gone" (Edge Cases) and the answer goes to the owner instead |
| `work-items/blocks.ts:6` | `BLOCK_KINDS`, frozen by a DDL CHECK | No new kind: a decision blocks as `needs_input` (D1) |
| `work-items/blocker-comment.ts:33`, `:90` | `BLOCKER_COMMENT_WINDOW_MS`, `blockerCommentFor` | Not used: ask names its comment as the blocker directly |
| `work-items/blocker-addressee.ts:47` | `blockerAddressee` | The `@operator` addressee |
| `gateway/api.ts:2799`, `:2862`, `:2877` | `POST /api/work-items/:id/status`; `blockerCommentId` in the move's detail | What ask does in one step, without the agent making the call |
| `work-items/transitions.ts:146` | `transition()`: one transaction, optimistic `WHERE status = from` | Ask, answer and withdraw move the Todo through it |
| `work-items/transitions.ts:250` | `if (target !== 'blocked') clearStopCause(...)` | **The withdraw hook** (FR-015): leaving `blocked` any other way withdraws the open decision in the same transaction |
| `work-items/block-reason.ts:74` | `blockReasonOf` → the blocker comment's text | Gains the decision summary when the blocker comment is a decision |
| `gateway/work-item-payload.ts:25` | `attentionLaneOf` | Unchanged: a decision Todo is an ordinary `needs_input` block on the operator |
| `work-items/store.ts:608` | `needsAttentionFor` SQL | Unchanged, for the same reason |
| `work-items/comment-meta.ts:37` | Additive side table created lazily, never in `REQUIRED_TABLE_SQL` | Precedent for the `decisions` table |
| `work-items/migrate.ts:499` | `REQUIRED_TABLE_SQL`: the boot verifier's byte-for-byte shape map | Not touched |
| `work-items/member-identity.ts:61` | `outwardComment` | Comments gain an optional `decision` |
| `work-items/retired-approvals.ts` | The removed approvals subsystem's boot conversion | Rejected (D1); its tables stay inert |
| `accounts/member-routes.ts:88`, `:89` | Member comment routes | The member answer route joins this table |
| `accounts/member-access.ts:133` | `requireBoardRole(ctx, granted, minimum)` | D3: `owner` |
| `accounts/board-members.ts:5` | `BOARD_ROLES = viewer, collaborator, owner` | |
| `accounts/member-chat-access.ts:14` | `memberMaySendMessages = () => false` | Why chat decisions are operator-only (FR-020) |
| `gateway/department-scope/rules.ts:59`, `:111` | `SCOPED_ROUTES`, `REFUSED_ROUTES`; an unclassified route fails a test | Every new route is classified (FR-022) |
| `gateway/remote-mcp/rules.ts:25` | `ALLOWED_ROUTES` for remote MCP connectors | Not extended: connector sessions do not ask |
| `voice/attachment.ts:410` | `onDelta`: speaks `text` deltas only; blocks are ignored | Hears the `decision` block put/patch |
| `voice/dispatcher.ts:92` | `Dispatcher.dispatch(input)`: an utterance becomes a delivery | The decision intercept sits in front of it |
| `voice/deliver.ts:101` | `deliverVoiceMessage` | Not reached by an utterance taken as an answer (FR-018) |
| `events/voice-protocol.ts:134`, `:289` | `VoiceClientFrame`, `VoiceServerFrame` unions | One frame each way |
| `specs/009-voice-mode/contracts/voice-socket.md` | The voice socket contract (frames, invariants) | Updated with the two frames |
| `web/lib/blocks.ts:3` | Web `ChatBlockType` | Adds `decision` |
| `web/components/chat/chat-blocks.tsx:37`, `:68` | `ChatBlockInline`; the `todo-activity` branch | Renders `DecisionCard` |
| `web/components/chat/chat-messages.tsx:629`, `:747` | `MessageRow` renders blocks inline | Unchanged |
| `web/routes/todos/task-page/comment-body.tsx:19` | `CommentMarkdown` | A decision comment renders the card instead |
| `web/routes/todos/needs-you-view.tsx:156` | `NeedsYouCard` and its quoted blocker | Shows the card inline (G2: no new tab) |
| `web/routes/todos/board/card.tsx:46` | The board card's one-line blocker | Question plus state chip |
| `web/components/chat/voice-control.tsx:163`, `web/components/chat/use-voice.ts:218` | Voice control and its socket hook | The confirmation buttons (G3) |
| `specs/012-decision-prompts/concepts/decision/cards.mjs` | Concept A markup and states | The visual contract for the web card (G1) |

## Summary

A **decision** is one row in a new additive table, `decisions`, in the gateway database. Asking
creates the row and, in the same step, the card: a `decision` chat block in the asker's chat, and
for a Todo also a decision comment that becomes the Todo's blocker (an ordinary `blocked` /
`needs_input` / `@operator` stop, D1). Answering is one conditional `UPDATE … WHERE state = 'open'`:
the row that changes wins (FR-010). In that transaction the Todo moves back to `executing` and the
answer's outbox delivery is claimed. After commit the delivery is sent; it carries the card's
resolved patch, so the asker's chat shows the answer as it wakes. Every other surface reads the
row. Voice listens for the block and intercepts the next utterance.

There is no new state machine beside `blocked`, no new block kind, and no change to the outbox's
`CHECK`. The only new surface every session pays for is one MCP tool.

## Technical Context

**Language/Version**: TypeScript on Node 24 (gateway), React 19 + Vite (web).

**Primary Dependencies**: better-sqlite3, the existing MCP server and HeroUI v3 on Hero tokens.

**Storage**: one new additive table, `decisions`, created lazily by its own module (like
`work_item_comment_meta`), never in `REQUIRED_TABLE_SQL`.

**Testing**: vitest in `packages/hundredfold` and `packages/web`; the live sandbox (fake engine,
fake speech providers) for the acceptance demo.

**Target Platform**: the gateway on Linux; the web on desktop and phone; the voice socket shared
by the web and the native shell.

**Project Type**: monorepo (gateway, web, shared events).

**Performance Goals**: SC-002 (answer turn within 5 s), SC-004 (every surface resolved within 2 s).

**Constraints**: SC-003 (50 concurrent answers, exactly one recorded and delivered), SC-006
(at most 180 manifest tokens), SC-007 (Hero, AA, no clipping).

**Scale/Scope**: one open decision per target; a handful open at any time.

## Constitution Check

| Principle | Verdict |
| --- | --- |
| I. Fork does not return upstream | Pass. Nothing upstream-shaped. |
| II. A company that runs itself | Pass. It shortens the operator's decision loop and keeps an audit trail (who answered, when, through which surface). |
| III. Verify the premise | Pass. Each "today" claim in the spec is a row above. |
| IV. Footprint Ladder | **Rung 5, justified** in Complexity Tracking. |
| V. No speculative infrastructure | Pass. No expiry timer, no multi-select, no connector buttons (D5–D7). One table, one service module, no strategy layer. |
| VI. Tests that can fail | Pass. The contract tests are race, refusal, lifecycle and permission tests. No snapshots, no constant restating. |
| VII. `file:line` table | This plan opens with it. Re-verify before each child starts. |
| VIII. Comments explain why | Applies to the implementation. |

## Project Structure

### Documentation (this feature)

```text
specs/012-decision-prompts/
├── spec.md          # approved
├── plan.md          # this file
├── research.md      # the hard calls and the rejected options
├── data-model.md    # the decisions table, states, transitions
├── contracts/
│   ├── mcp-tool.md     # ask_decision
│   ├── http-api.md     # ask, withdraw, answer, read, member answer
│   ├── chat-block.md   # the decision block and the comment's decision field
│   └── voice.md        # read-out, matching and the two socket frames
├── quickstart.md    # the live sandbox run QA repeats
├── tasks.md         # the split into child work
└── concepts/        # design concept A (adopted), B and C
```

### Source Code

```text
packages/hundredfold/src/
├── decisions/                 # new: store.ts (table + queries), service.ts (ask/answer/withdraw), text.ts (fallback and read-out)
├── mcp/decision-tools.ts      # new: ask_decision
├── gateway/decision-api.ts    # new: the routes, called from api.ts
├── accounts/member-routes.ts  # + member answer route
├── work-items/transitions.ts  # + withdraw hook
├── work-items/block-reason.ts # + decision summary
├── shared/{types,blocks}.ts   # + "decision" block type
├── voice/{attachment,dispatcher}.ts, voice/decision-voice.ts (new: matcher and voice state)
packages/gateway-events/src/voice-protocol.ts   # + two frames
packages/web/src/
├── components/decisions/      # new: decision-card.tsx, use-answer-decision.ts
├── components/chat/chat-blocks.tsx, voice-control.tsx
├── routes/todos/{needs-you-view.tsx, board/card.tsx, task-page/comment-body.tsx, task-page/*}
```

**Structure Decision**: one gateway module (`decisions/`) owns the row and every transition of it.
Routes, the MCP tool, the transition hook and voice all call its service. They never write the
table themselves, so first-answer-wins and the Todo move live in one place.

## Complexity Tracking

| Violation | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Rung 5: a new core MCP tool, `ask_decision` | Every agent that can be blocked must be able to ask. The tool serves both targets (chat and Todo) and withdraw, so it is one tool, not three. | **Rung 1**, extend `comment_work_item` with a `decision` field: it cannot target a chat, and it would tax the most-used tool's schema anyway. **Rung 2**, a skill or CLI: an agent cannot call a CLI that needs its verified session identity without the tool path. **Rung 3**, gate it behind config: decisions are for every employee, so a gate would be set on and pay the same tokens. **Rung 4**, a plugin or out-of-process server: it needs the caller's verified session and the gateway's database in one transaction. Cost: Pi is at the ceiling (4760 of 4760, `tool-manifest-budget.test.ts:11`, `:367`), so the ceiling rises by the measured cost, capped at 180 (SC-006). The tool description is one line. |
| A new table rather than columns | Exact-shape verifier (`work-items/migrate.ts:499`) refuses columns on existing tables | None simpler; precedent `comment-meta.ts:37` |
