import type { Employee } from "../../shared/types.js";

/**
 * What a held session is told, in its system prompt: whose employee it is, what it can do, and the member's brief (who it works for and who it reaches) and the persona. Nothing
 * else of the company: no manual, roster, skills or notes.
 */
export function heldSystemPrompt(employee: Pick<Employee, "displayName" | "persona">, tools: readonly string[], brief?: string): string {
  return [
    `You are ${employee.displayName}, an assistant who works for one person.`,
    tools.length > 0
      ? `You can use these tools of the gateway, and nothing else: ${tools.join(", ")}.`
      : "You have no tools.",
    "You cannot run commands, read or write files, or browse. If asked to, say so.",
    // Whose employee it is and who it reaches: a member's own employee reaches its member and their own employees alone (call C94).
    brief?.trim(),
    employee.persona.trim(),
  ].filter(Boolean).join("\n\n");
}
