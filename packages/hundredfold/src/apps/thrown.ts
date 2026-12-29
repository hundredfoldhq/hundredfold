import { inspect } from "node:util";

/** What was thrown, as text. An app can throw anything at all, so describing it never throws and calls none of it. */
export function describeThrown(thrown: unknown): string {
  try {
    const message = (thrown as { message?: unknown } | null | undefined)?.message;
    if (typeof message === "string" && message) return message;
    // A generous bound only: a cut through a secret would leave most of it where nothing can recognise it.
    return inspect(thrown, { customInspect: false, depth: 1, breakLength: Infinity }).slice(0, 64 * 1024);
  } catch {
    return "a value that cannot be shown";
  }
}
