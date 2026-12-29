import type { PartialStreamWriter } from "../partial-stream.js";
import type { TurnSurface } from "./types.js";

/**
 * A compaction's own output is a summary written for the model. An engine may stream it like any reply, so whichever
 * way a compaction runs (a `/compact` turn, or one ahead of a message), its turn goes through these two: otherwise the
 * summary shows in the chat, goes out to connectors and is read aloud in a voice call.
 */

/** Nothing the compaction streams is kept. */
export const DISCARDED_STREAM: PartialStreamWriter = { persist: (delta) => delta, finish() {} };

/** The surface sees the compaction's status and the meter moving, not its prose. */
export function compactionSurface(surface: TurnSurface): TurnSurface {
  return {
    ...surface,
    delta: (delta) => {
      if (delta.type === "status" || delta.type === "context") surface.delta(delta);
    },
  };
}
