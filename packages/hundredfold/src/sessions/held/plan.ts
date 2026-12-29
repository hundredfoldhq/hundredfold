import type { Employee } from "../../shared/types.js";
import type { TurnPlan } from "../turn/types.js";
import { heldSystemPrompt } from "./context.js";

/**
 * A held session's turn plan, made from the one every turn has: no board reminder, no notice of what moved while it was
 * paused, nothing of memory, and a system prompt that says whose employee it is, what it can do and its persona, and nothing of the company's.
 */
export function heldPlan(plan: TurnPlan, employee: Pick<Employee, "displayName" | "persona"> | undefined, tools: readonly string[], brief?: string): TurnPlan {
  const { boardReminder: _reminder, pauseNotice: _notice, pauseStamp: _stamp, memory: _memory, ...rest } = plan;
  const who = employee ?? { displayName: "Assistant", persona: "" };
  return { ...rest, prepareContext: () => ({ fingerprint: "held", refresh: undefined, systemPrompt: heldSystemPrompt(who, tools, brief) }) };
}
