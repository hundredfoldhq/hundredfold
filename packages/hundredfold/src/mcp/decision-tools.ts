import { gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpContext, type HundredfoldMcpTool } from "./toolkit.js";
import { assertIdentity, gatewayFailure } from "./work-item-result.js";

/**
 * `ask_decision`: put a choice to the operator and end the turn; the answer wakes the asker. One tool serves
 * both targets (the asker's own chat, or one Todo it is executing) and the withdrawal of its own open decision,
 * so a session pays for one schema, not three. The gateway takes the asker from the caller's verified identity.
 *
 * The description is terse on purpose: this tool pays its own way against the fixed manifest token budget
 * (`__tests__/tool-manifest-budget.test.ts`), and `required` is empty because `withdraw` alone is a valid call.
 */
const askDecision: HundredfoldMcpTool = {
  name: "ask_decision",
  description: "Ask the operator to choose; END YOUR TURN, the answer wakes you. withdraw: id cancels yours.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, detail: { type: "string" } }, required: ["label"] } },
      recommended: { type: "number" },
      other: { type: "boolean" },
      context: { type: "string" },
      todo: { type: "string", pattern: "^[A-Z]{3}-[1-9][0-9]*$" },
      withdraw: { type: "string" },
    },
  },
  handler: async (args, ctx) => {
    assertIdentity(ctx);
    return args.withdraw !== undefined ? withdraw(args.withdraw, ctx) : ask(args, ctx);
  },
};

async function withdraw(value: unknown, ctx: HundredfoldMcpContext): Promise<unknown> {
  if (typeof value !== "string" || !value.trim()) throw new HundredfoldMcpToolError("withdraw must be a decision id such as dec_0a1b2c3d4e5f");
  const id = value.trim();
  const { status, body } = await gatewayRequest(ctx, "POST", `/api/decisions/${encodeURIComponent(id)}/withdraw`, {});
  if (status >= 400) throw gatewayFailure(`withdrawing decision "${id}"`, status, body);
  return { decision: (body as { decision?: unknown }).decision, hint: "Withdrawn." };
}

/** The tool's names for the gateway's: `other` is `allowOther`, `todo` is `workItemId`. */
const ASK_FIELDS: ReadonlyArray<[tool: string, route: string]> = [
  ["question", "question"], ["options", "options"], ["recommended", "recommended"], ["other", "allowOther"], ["context", "context"], ["todo", "workItemId"],
];

async function ask(args: Record<string, unknown>, ctx: HundredfoldMcpContext): Promise<unknown> {
  if (typeof args.question !== "string" || !Array.isArray(args.options)) {
    throw new HundredfoldMcpToolError("send question and options (2 to 4, each with a label), or withdraw with a decision id");
  }
  const payload = Object.fromEntries(ASK_FIELDS.filter(([tool]) => args[tool] !== undefined).map(([tool, route]) => [route, args[tool]]));
  const { status, body } = await gatewayRequest(ctx, "POST", "/api/decisions", payload);
  if (status >= 400) throw gatewayFailure("asking the decision", status, body);
  const decision = (body as { decision?: { id?: unknown; state?: unknown; target?: unknown } }).decision ?? {};
  return { decision: { id: decision.id, state: decision.state, target: decision.target }, hint: "End your turn now; the answer arrives as a message." };
}

export function buildDecisionTools(): HundredfoldMcpTool[] {
  return [askDecision];
}
