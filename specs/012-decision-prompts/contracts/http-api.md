# Contract: HTTP routes

All bodies are JSON and byte-capped at 64 KiB, as Todo comments are. Errors are
`{ error: string, code: string, decision?: DecisionWire }`. `DecisionWire` is defined in
`data-model.md`. QA diffs every row below, live (status and response keys).

## `POST /api/decisions` — ask

**Caller**: a verified agent session (`resolveScopedWriteCallerIdentity`). Operator, member and
unverified callers get 403 `decision_session_only`.

**Body**:

```json
{
  "question": "…",
  "options": [{ "label": "…", "detail": "…" }],
  "recommended": 2,
  "allowOther": true,
  "context": "…",
  "workItemId": "ABC-1"
}
```

Only `question` and `options` are required. Without `workItemId`, the decision targets the caller's
own chat.

| Status | `code` | When |
| --- | --- | --- |
| 201 | — | `{ decision }`. Chat: block put in the caller's chat. Todo: comment added, Todo `blocked` (`needs_input`, `@operator`), block put in the caller's chat |
| 400 | `decision_invalid` | A limit or shape is broken. The message names the field and the limit |
| 403 | `decision_session_only` | Not a verified session |
| 403 | `decision_not_executing` | Todo target, and the caller is not the session executing it |
| 404 | `not_found` | Todo outside the caller's department scope: the same body as an unknown Todo, so scope does not reveal that it exists |
| 404 | `not_found` | No such Todo |
| 409 | `decision_open` | The target already has an open decision; `decision` is the open one |

## `POST /api/decisions/:id/withdraw` — withdraw

**Caller**: the asker session only. Body: `{}`.

| Status | `code` | When |
| --- | --- | --- |
| 200 | — | `{ decision }` withdrawn (`asker`); a Todo blocked on it is `executing` |
| 403 | `decision_not_asker` | Any other caller |
| 403 | `decision_not_executing` | Todo target, and the asker was detached from the Todo (or an ancestor): it can no longer move the Todo, so it cannot withdraw on it. The Todo's owner can still act |
| 404 | `not_found` | No such decision |
| 409 | `decision_resolved` | Already answered or withdrawn; `decision` is the current state |

## `POST /api/decisions/:id/answer` — answer (operator)

**Caller**: the operator (bearer token or operator account). A session caller gets 403
`decision_agents_cannot_answer`. A member uses the member route.

**Body**:

```json
{ "option": 2, "surface": "chat" }
```

or

```json
{ "text": "…", "surface": "needs-you" }
```

Exactly one of `option` or `text` is required. `surface` is one of `chat`, `todo`, `needs-you`,
`voice`.

| Status | `code` | When |
| --- | --- | --- |
| 200 | — | `{ decision }` answered. A Todo moved `blocked → executing`. One `decision-answer` delivery is claimed and sent |
| 400 | `decision_invalid` | No option or text, or both; unknown option; text empty ("Write an answer, or pick an option") or over 2,000; text while Other is off; text the block validator refuses (markup such as `<script` or a `javascript:` URL) |
| 403 | `decision_agents_cannot_answer` | A session caller |
| 404 | `not_found` | No such decision |
| 409 | `decision_resolved` | Lost the race, or already answered or withdrawn. Message: "Already answered: 2 · <label>, by <who>, at <time>", or "This decision was withdrawn by the agent", or "…closed with the Todo". `decision` is the current state |
| 410 | `decision_asker_gone` | A chat decision whose asker is gone: missing, deleted, archived, or a session that cannot be resumed. An idle, stopped or errored asker is not gone; delivery wakes it. The decision stays open. A Todo decision never answers 410 (D2) |

## `GET /api/decisions/:id` — read (operator)

200 `{ decision }` with `viewer` computed for the caller; 404 otherwise. Session callers are
refused 403 (they read their decisions through their own tool results and transcript).

## `POST /api/member/decisions/:id/answer` — answer (member)

Same body and responses as the operator route, plus these member-only rules:

| Status | `code` | When |
| --- | --- | --- |
| 403 | `decision_operator_only` | A chat decision |
| 404 | `not_found` | A Todo decision on a Todo the member cannot read |
| 403 | `role` | A member below board `owner` on the Todo's board (`requireBoardRole(…, "owner")`). The text says "Only the operator and owners of this board can answer" |

The `answer.by` field is `{ userId, name }` in operator reads, and the name only in member reads.

## Existing responses that gain fields

- **Outward comment** (operator and member serialisers): `decision?: DecisionWire` on the decision
  comment.
- **Todo payload** (detail and compact, operator and member): `openDecision?: DecisionWire` (the full
  wire shape of the open decision, `viewer` per reader; members get no raw ids beyond the decision
  id). `blockReason.text` is the question when the blocker is a decision comment.

## Existing comment routes gain refusals

`PATCH` and `DELETE` on `/api/work-items/:id/comments/:cid` and `/api/member/todos/:id/comments/:cid`
(enforced once, in the shared comment writer; authorship is checked first, so a non-author still gets
the existing 403):

| Status | `code` | When |
|---|---|---|
| 409 | `decision_open` | `DELETE` on a comment that holds an open decision ("Withdraw or answer the decision first"). Once the decision is resolved, delete works and the decision row stays readable. |
| 409 | `decision_comment` | `PATCH` on a decision comment, in any state: its body is generated from the decision. |

## Department scope and remote MCP

**Department scope** (`gateway/department-scope/rules.ts`):
- In `SCOPED_ROUTES`:
  - `POST /api/decisions`, checked against `workItemId` when one is given;
  - `POST /api/decisions/:id/withdraw`, where the asker check is enough.
- In `REFUSED_ROUTES`, with the reason "decisions are answered by people":
  - `POST /api/decisions/:id/answer`;
  - `GET /api/decisions/:id`.

**Remote MCP** `ALLOWED_ROUTES` is unchanged: connector sessions do not ask.

## Delivery to the asker

There is one outbox row per answered decision:
- `delivery_kind` is `decision-answer`;
- `source_attempt` is `decision:<id>`;
- `reachRunningTurn` is `true`;
- `payload.block` is the card's resolved patch;
- for a chat decision, `source_kind` is `session` and `source_id` is the asker;
- for a Todo decision, `source_kind` is `work-item` and `source_id` is the Todo.

`payload.message` is what the agent reads:

```
Decision dec_… answered by the operator (needs-you): 2 · Affected tenants first.
Question: How should the streaming export roll out?
```

For free text, `Answer: "<text>"` replaces the option line.

For a Todo decision whose asker is gone, the row goes to the Todo's owner (D2), with the same
message plus "You own <Todo id>; its asker session is gone."
