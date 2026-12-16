# Data Model: Decision Prompts

## Table `decisions` (additive, created lazily by `decisions/store.ts`)

```sql
CREATE TABLE IF NOT EXISTS decisions (
  id               TEXT PRIMARY KEY CHECK (id GLOB 'dec_[0-9a-f]*' AND length(id) = 16),
  asker_session_id TEXT NOT NULL,
  asker_employee   TEXT,
  target_kind      TEXT NOT NULL CHECK (target_kind IN ('chat', 'todo')),
  target_key       TEXT NOT NULL,           -- 'chat:<sessionId>' or 'todo:<workItemId>'
  work_item_id     TEXT,                    -- set when target_kind = 'todo'
  comment_id       TEXT,                    -- the decision comment, when target_kind = 'todo'
  question         TEXT NOT NULL,
  options          TEXT NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
  recommended      INTEGER,                 -- 1-based option number, or NULL
  allow_other      INTEGER NOT NULL CHECK (allow_other IN (0, 1)),
  context          TEXT,
  state            TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'withdrawn')),
  answer_option    INTEGER,                 -- 1-based, or NULL for free text
  answer_text      TEXT,                    -- free text, or NULL
  answered_by      TEXT,                    -- 'operator' or 'user:<id>'
  answer_surface   TEXT CHECK (answer_surface IS NULL OR answer_surface IN ('chat', 'todo', 'needs-you', 'voice')),
  answered_at      TEXT,
  delivered_to     TEXT,                    -- the session the answer was delivered to (the asker, or the owner per D2)
  withdrawn_reason TEXT CHECK (withdrawn_reason IS NULL OR withdrawn_reason IN ('asker', 'todo-moved', 'todo-closed')),
  withdrawn_at     TEXT,
  created_at       TEXT NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS decisions_one_open_per_target ON decisions(target_key) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS decisions_by_work_item ON decisions(work_item_id) WHERE work_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS decisions_by_comment ON decisions(comment_id) WHERE comment_id IS NOT NULL;
```

`options` holds `[{ "n": 1, "label": "…", "detail": "…" }, …]`. The option id is its number `n`,
so the screen, the voice and the answer all name the same thing (G4).

The table has no foreign keys. A deleted session leaves its decisions readable, and that absence
is how "asker gone" is detected. A Todo deleted with its comments takes nothing with it. Readers
treat a decision whose comment is missing as withdrawn (`todo-closed`).

**Limits, enforced by `decisions/service.ts`**, each refusal naming the limit:

| Field | Limit |
| --- | --- |
| question | 1–300 chars |
| options | 2 to 4 |
| label | 1–80 chars, distinct case-insensitively |
| detail | at most 200 chars |
| context | at most 1,000 chars |
| free-text answer | 1–2,000 chars after trim |

## States and transitions

```
           ask
            │
            ▼
         ┌──────┐   answer (first wins)    ┌──────────┐
         │ open │ ───────────────────────► │ answered │
         └──────┘                          └──────────┘
            │ withdraw (asker) / Todo leaves blocked / Todo closed
            ▼
       ┌───────────┐
       │ withdrawn │
       └───────────┘
```

A decision leaves `open` exactly once. Every leave is the conditional
`UPDATE … WHERE id = ? AND state = 'open'`.

| Event | Decision | Todo (target `todo`) | Chat card | Delivery |
| --- | --- | --- | --- | --- |
| ask (chat) | insert `open` | — | put | — |
| ask (Todo) | insert `open` + comment | `executing → blocked` (`needs_input`, blocker = the comment, `@operator`) | put in asker chat | — |
| answer | → `answered` | `blocked → executing` | patch (in the delivery) | `decision-answer`, once |
| withdraw (asker) | → `withdrawn` (`asker`) | `blocked → executing` | patch | — |
| Todo leaves `blocked` otherwise | → `withdrawn` (`todo-moved`) | (the move itself) | patch | — |
| Todo closed | → `withdrawn` (`todo-closed`) | (the move itself) | patch | — |

## Outward shape (every read, per reader)

```ts
interface DecisionWire {
  id: string;                         // dec_…
  target: { kind: "chat"; sessionId: string } | { kind: "todo"; workItemId: string; commentId: string };
  asker: { sessionId: string; employee: string | null };
  question: string;
  options: { n: number; label: string; detail?: string }[];
  recommended: number | null;
  allowOther: boolean;
  context: string | null;
  state: "open" | "answered" | "withdrawn";
  answer?: { option: number | null; label: string | null; text: string | null; by: "operator" | { userId: string; name: string }; surface: "chat" | "todo" | "needs-you" | "voice"; at: string };
  withdrawn?: { reason: "asker" | "todo-moved" | "todo-closed"; at: string };
  createdAt: string;
  viewer: { canAnswer: boolean; reason?: string };   // FR-024, computed for the caller
}
```

`viewer.canAnswer` is authority, not state: whether this reader may answer this decision at all. It
stays true for the operator on a resolved decision. A card shows answer controls only when
`state === "open"` and `viewer.canAnswer`. A session (agent) reader always gets `canAnswer: false` with a reason, since agents never
answer.

An asker is gone when its session is missing, deleted or archived, or detached from the Todo (or an
ancestor) for a Todo decision. Detachment is a Todo's matter only: a chat decision's asker is not gone
because it was detached from some Todo, its chat is still live. A session that is idle, stopped or in error is not gone: the delivery
wakes it like any other.

Member serialisation (every place a member reads this shape: the outward comment, `openDecision`)
shows `by` as `{ name }` (the answerer's name), omits `asker.sessionId` (the key is absent, not empty), and carries no other raw id beyond what
the member serialiser already exposes for that Todo and comment.

## Where the wire shape appears

- A `GET /api/decisions/:id` response, and the `decision` key of every answer and withdraw response.
- The `decision` field of an outward comment whose `id` is a decision comment (operator and member
  serialisers).
- `openDecision` on the Todo payload (detail and compact): the full wire shape of the Todo's open
  decision, with `viewer` for that reader. This is what the board card, the Todo status text
  (FR-026) and Needs-you read; Needs-you renders the answerable card from it with no second fetch,
  for the operator and for a member alike (a member answers through the member answer route).
- The `decision` chat block's `payload`. The block carries the full wire shape at put and at every
  patch, with `viewer: { canAnswer: true }`. Chat is the operator's surface (FR-020), so no other
  reader sees it.
