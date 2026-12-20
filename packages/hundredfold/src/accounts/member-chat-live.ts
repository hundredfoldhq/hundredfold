import { getLiveAnswerBlock } from "../sessions/partial-stream.js";
import { getPartialMessages, getSession, insertMessage } from "../sessions/registry.js";
import type { Session } from "../shared/types.js";

/**
 * The words a running turn has written so far, as a member's read carries them (call C95). It is the operator's live head
 * (`liveStream` of `GET /api/sessions/:id`) with what a member's read leaves out of the stored rows added to it: the text block being
 * streamed, whole, with its number, so that a `chat:delta` of the same `streamBlock` is placed by its `offset`; and `before`, the turn's
 * earlier text blocks (those a tool call closed), oldest first, since a member's read holds no row of a turn that is not over.
 */
export interface LiveHead {
  block: number;
  text: string;
  before?: string[];
}

/** The turn's earlier text blocks that were stored: answer prose only, no thinking, no call, no card, and not the block being streamed. */
function earlierWords(session: Session, streaming: string | null): string[] {
  return getPartialMessages(session.id)
    .filter((row) => row.id !== streaming && row.role === "assistant" && !row.toolCall && !row.blocks?.length && row.content.trim() !== "")
    .map((row) => row.content);
}

/** The live head of the session's running turn, or undefined when none runs or none has written a word yet. */
export function liveHeadOf(session: Session): LiveHead | undefined {
  if (session.status !== "running") return undefined;
  // The answer only: while the model thinks the block is empty, and what it thinks is never sent.
  const live = getLiveAnswerBlock(session.id, session.attemptToken);
  if (!live) return undefined;
  const before = earlierWords(session, live.messageId);
  if (before.length === 0 && live.text === "") return undefined;
  return { block: live.block, text: live.text, ...(before.length > 0 ? { before } : {}) };
}

/** Everything the turn has written so far as one text, in order; empty when it has written nothing. */
export function wordsSoFar(head: LiveHead | undefined): string {
  return head ? [...(head.before ?? []), head.text].filter((part) => part.trim() !== "").join("\n\n") : "";
}

/** What a message's `turnOutcome` says of an answer a stop cut off. */
export const CUT_OFF = "cut-off";

/**
 * Keeps what a running turn has written so far as the chat's last message, marked as cut off, before the turn is ended for good (call C88:
 * its employee was removed). A turn that is stopped drops its own prose when it settles, and what was written is the member's to read.
 * Nothing is written when no turn runs or none has written a word. The session is read again here, since the caller's copy may be stale.
 */
export function keepWordsSoFar(session: Session): boolean {
  const live = getSession(session.id);
  const words = live ? wordsSoFar(liveHeadOf(live)) : "";
  if (words === "") return false;
  insertMessage(session.id, "assistant", words, undefined, undefined, undefined, { assistantPhase: "final", turnOutcome: CUT_OFF });
  return true;
}
