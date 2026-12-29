# Contract: MCP tool `ask_decision`

One tool, on the belt for every session (`mcp/server.ts`), defined in `mcp/decision-tools.ts`.

```json
{
  "name": "ask_decision",
  "description": "Ask the operator to choose; END YOUR TURN, the answer wakes you. withdraw: id cancels yours.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "question": { "type": "string" },
      "options": { "type": "array", "items": { "type": "object", "properties": { "label": { "type": "string" }, "detail": { "type": "string" } }, "required": ["label"] } },
      "recommended": { "type": "number" },
      "other": { "type": "boolean" },
      "context": { "type": "string" },
      "todo": { "type": "string", "pattern": "^[A-Z]{3}-[1-9][0-9]*$" },
      "withdraw": { "type": "string" }
    }
  }
}
```

The description wording may be tightened to meet the budget. The arguments and their meaning may
not change.

- `required` is empty because `withdraw` alone is a valid call. The handler refuses a call that has
  neither `withdraw` nor `question` and `options`.
- `recommended` is the 1-based option number.
- `other` defaults to `true`.
- Without `todo`, the decision goes to the caller's own chat.

**Ask** → `POST /api/decisions`, returning:

```json
{ "decision": { "id": "dec_…", "state": "open", "target": { … } }, "hint": "End your turn now; the answer arrives as a message." }
```

**Withdraw** → `POST /api/decisions/:id/withdraw`, returning `{ decision, hint: "Withdrawn." }`.

Errors are the gateway's refusal text, passed through `gatewayFailure`. Examples:
- "options: 2 to 4 are allowed";
- "this Todo already has an open decision dec_…; withdraw it first";
- "only the session executing ABC-1 can ask on it".

**Budget** (`mcp/__tests__/tool-manifest-budget.test.ts`):
- `MAX_MANIFEST_TOKENS` rises from 4760 by the measured Pi cost of this tool, at most 180 (SC-006);
- the attested rpc, pi and openai numbers are re-attested;
- `toHaveLength(53)` becomes 54;
- `ask_decision` joins both lists in `tool-manifest-expectations.ts`.
