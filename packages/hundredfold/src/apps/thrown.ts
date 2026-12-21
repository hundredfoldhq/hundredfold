import { inspect } from "node:util";

/** What was thrown, as text. An app can throw anything at all, so describing it never throws and calls none of it. */
export function describeThrown(thrown: unknown): string {
  try {
    const message = (thrown as { message?: unknown } | null | undefined)?.message;
    if (typeof message === "string" && message) return message;
    return inspect(thrown, { customInspect: false, depth: 1, breakLength: Infinity }).slice(0, 500);
  } catch {
    return "a value that cannot be shown";
  }
}
