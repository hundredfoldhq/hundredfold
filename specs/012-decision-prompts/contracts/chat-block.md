# Contract: the `decision` chat block and the card

## Block

```ts
{ op: "put" | "patch", block: { id: "<decision id>", type: "decision", status: "waiting" | "done", payload: DecisionWire } }
```

- **Put**: when a decision is asked, in the asker's chat. This holds for a Todo decision too
  (FR-008).
- **Patch**: on answer (carried by the delivery's `payload.block`) and on withdraw (written
  directly through `persistAndEmitActivityBlock`).
- **Status**: `waiting` while open, `done` once resolved.
- **Fallback text** (`blockFallbackText`): `decisions/text.ts` (research R6). It is what transcript
  read-back, connectors and clients without the type show. The web never shows a decision block's
  message text beside the card: a message carrying a `decision` block renders the card only.

## The card (web, `components/decisions/decision-card.tsx`)

One component, used on every surface:

| Surface | Where it is drawn | What it shows |
| --- | --- | --- |
| Chat | Block | Full card |
| Todo comment thread | `decision` field on the comment | Full card |
| Needs-you | Inline in the Todo's card, under its Blocked group | Full card |
| Board card | Compact row | Question and state chip only |
| Todo page | Block reason | Question and state chip only |
| Phone | Same as above | Rows full width, 44 px or taller |

It follows concept A (`specs/012-decision-prompts/concepts/`, variant `a-rows`) as the visual
contract (G1):
- **Header**: the asker's avatar and name, "asked for a decision", the time, and a state chip.
  The chip reads "Waiting for you" (for a reader who can answer), "Waiting on the operator" (for
  a reader who cannot), "Answered" or "Withdrawn".
- **Body**: the question (a heading), then the context line.
- **Options**: one row per option, full width, with its number, its label in bold and the detail
  under it. The recommended row carries a "Recommended" chip.
- **Other**: an "Other answer…" input and Send. Send is disabled until there is text.
- **Footer**: the reminder line "The first answer counts."

| State | What the card shows |
| --- | --- |
| Open, `viewer.canAnswer` | The rows are buttons |
| Open, not `canAnswer` | The same rows, not interactive, and no Other box. A lock icon plus `viewer.reason` in text |
| Answered | "Answered: <n> · <label>, by <you / name>, at <time>" (or the free text), the chosen row marked "Chosen", controls gone. "from voice" when the surface was voice |
| Withdrawn | "Withdrawn by the agent", "Closed with the Todo" or "The Todo moved on", with controls gone |
| Refused (409) | The card re-renders from the `decision` in the response and adds "Your choice, <n> · <label>, was not sent" |
| Gone (410) | "The session that asked this is gone", and the card stays open |

**Rules**: Hero tokens and the shared primitives only. No raw colours, no `.glass-*`, no blur.
Every state is shown in text and an icon, not colour alone. SC-007 applies at 1440x900 and
390x844, light and dark.
