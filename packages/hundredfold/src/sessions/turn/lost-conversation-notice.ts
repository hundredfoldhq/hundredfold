import { rateLimitEngineLabel } from "../../shared/rateLimit.js";

/**
 * What the chat says when the engine's own conversation could not be resumed and a new one was started in its place:
 * because the engine no longer has it (`gone`), or because it was started on another account than the one the
 * session's profile signs in as now (`other-account`), which the engine will not resume without copying its history there.
 * `reported` is the engine's own sentence for the first (`missingConversationReport`), quoted when there is one.
 */
export function lostConversationNotice(engineName: string, why: "gone" | "other-account" = "gone", reported?: string): string {
  const label = rateLimitEngineLabel(engineName);
  const cause = why === "other-account"
    ? `The ${label} conversation this chat was running was started on another account than the one this session now signs in as, so it could not be resumed. `
    : `${label} no longer has the conversation this chat was running${reported ? ` (it reported "${reported}")` : ""}, so it could not be resumed. `;
  return `⚠️ ${cause}`
    + "A new one was started and given the most recent messages from this chat; anything older is not in its memory. "
    + "Everything said here so far is still on this page.";
}
