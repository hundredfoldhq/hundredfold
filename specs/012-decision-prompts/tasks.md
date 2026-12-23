# Tasks: Decision Prompts

The work is split into three parts, each one child of work with its own branch, cut from
`spec/decision-prompts` and merged back into it after review. Read `plan.md`, `research.md`,
`data-model.md` and `contracts/` first; the contracts are the interface between the parts.

## Part 1: Gateway core (do first; parts 2 and 3 build on it)

- [ ] T101 `decisions/store.ts`: the table, indexes and queries (`data-model.md`). Created lazily; nothing added to `REQUIRED_TABLE_SQL`.
- [ ] T102 `decisions/text.ts`: the plain-text fallback, the agent's delivery message and the voice read-out (research R6; `contracts/voice.md`).
- [ ] T103 `decisions/service.ts`: ask, answer, withdraw and read, with limits, one open decision per target, and per-reader `viewer`. This is the only writer of the table.
- [ ] T104 Ask on a Todo in one transaction: the comment (body = fallback, session meta), the decision, and `transition` to `blocked` with `needs_input`, `@operator`, `blockerCommentId` and `unblockHint` (research R4).
- [ ] T105 Answer: the conditional update, the Todo `blocked → executing`, and the outbox claim, all in one transaction; send after commit; the `decision-answer` kind with `reachRunningTurn` and `payload.block` (research R2, R3).
- [ ] T106 Asker gone or detached: chat answers 410; a Todo decision is delivered to the owner (D2).
- [ ] T107 The withdraw hook at `work-items/transitions.ts:250`: leaving `blocked` without `opts.decision` withdraws the decision (`todo-moved` or `todo-closed`) and patches the card.
- [ ] T108 Chat block type `decision` (`shared/types.ts`, `shared/blocks.ts`), and put/patch through `persistAndEmitActivityBlock`.
- [ ] T109 Routes (`contracts/http-api.md`), including the member answer route (`requireBoardRole(…, "owner")`) and refusal of every session caller on answer.
- [ ] T110 Outward comment `decision`, Todo payload `openDecision`, and `blockReason` text = question; for operator and member serialisers alike, with no raw ids for members.
- [ ] T111 Department scope classification of every new route; remote MCP unchanged.
- [ ] T112 `mcp/decision-tools.ts` `ask_decision` (`contracts/mcp-tool.md`); the belt; the manifest budget re-attested (54 tools; ceiling +measured, at most 180).
- [ ] T113 Tests:
  - the 50-way race with exactly one delivery;
  - every refusal row in the contract;
  - each lifecycle row in `data-model.md`;
  - a member as owner, as collaborator, and as a non-reader;
  - a session caller;
  - a scoped session;
  - asker deleted and asker detached;
  - restart between commit and send.

  Red-check the race and withdraw-hook tests.

## Part 2: Web (can start against the contracts; live checks once part 1 lands)

- [ ] T201 Add `decision` to `web/lib/blocks.ts`. `components/decisions/decision-card.tsx` implements concept A and every state in `contracts/chat-block.md`. `use-answer-decision.ts` handles the 409 and 410 re-render ("Your choice … was not sent").
- [ ] T202 Chat: `ChatBlockInline` renders the card, live put and patch, desktop and phone.
- [ ] T203 Todo thread: a decision comment renders the card (operator view and member view; read-only with `viewer.reason`).
- [ ] T204 Needs-you: the card inline in the Todo's card (Blocked group). Surface `needs-you`. No new tab (G2).
- [ ] T205 Board card row and Todo page block reason: the question plus a state chip. The status text reads "Blocked · Waiting on you" or "Blocked · Waiting on the operator" (FR-026).
- [ ] T206 SC-007 check: 1440x900 and 390x844, light and dark, every card state, zero AA failures, no clipping, targets of 44 px or more on the phone. Hero tokens only.
- [ ] T207 Component tests:
  - each state;
  - controls absent when `canAnswer` is false;
  - the 409 re-render;
  - Send disabled until text.

## Part 3: Voice (after part 1 lands)

- [ ] T301 `events/voice-protocol.ts`: the `decision` and `decision_reply` frames. Update `specs/009-voice-mode/contracts/voice-socket.md`.
- [ ] T302 `voice/decision-voice.ts`: the deterministic matcher and the call's decision state (listening, confirm, idle).
- [ ] T303 `voice/attachment.ts`: hear the `decision` put and patch for the attached session; speak the read-out after any speaking turn; announce resolution elsewhere.
- [ ] T304 `voice/dispatcher.ts`: intercept the utterance before `deliverVoiceMessage`. Yes answers through `decisions/service.ts` with surface `voice`. An utterance it consumes never becomes a chat turn.
- [ ] T305 The web `voice-control`: Yes / No / "Cancel, decide later" during confirm (44 px), sending `decision_reply`. Check that the native shell ignores the unknown frame.
- [ ] T306 Tests:
  - the matcher table;
  - nothing answered without yes;
  - a tap equals the word;
  - answered elsewhere during confirm;
  - a stale `decision_reply` ignored;
  - a live round trip with the fake speech providers.

## Integration (principal)

- [ ] T401 Merge parts 1–3 into `spec/decision-prompts`, then run the full suites and the whole of `quickstart.md`.
- [ ] T402 Principal QA, including spec conformance.
