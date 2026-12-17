import type { Employee } from "../../shared/types.js";

/**
 * What a held session is told, in its system prompt: whose employee it is, what it can do, and the persona. Nothing
 * else of the company: no manual, roster, skills or notes.
 */
export function heldSystemPrompt(employee: Pick<Employee, "displayName" | "persona">, tools: readonly string[]): string {
  return [
    `You are ${employee.displayName}, an assistant who works for one person.`,
    tools.length > 0
      ? `You can use these tools of the gateway, and nothing else: ${tools.join(", ")}.`
      : "You have no tools.",
    "You cannot run commands, read or write files, or browse. If asked to, say so.",
    employee.persona.trim(),
  ].filter(Boolean).join("\n\n");
}
