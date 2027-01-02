import type { StreamDelta } from "../shared/types.js";

/**
 * Newer Claude models write the short notes between their tool calls as `thinking` blocks, which Claude Code prints
 * as ordinary text: words for the user, not reasoning. The two look alike while they stream, and when reasoning
 * summaries are asked for both carry readable text. The block's signature, which comes at its end, says which it is.
 * That marker is not part of the API's contract: without it a note reads as reasoning.
 */
export function isNoteSignature(signature: unknown): boolean {
  return typeof signature === "string" && Buffer.from(signature.slice(0, 128), "base64").includes("narration");
}

/** The words a block of an assistant transcript line shows the user: a text block's, or a note's. */
export function claudeSaidText(block: Record<string, unknown>): string {
  if (block.type === "text") return String(block.text ?? "");
  return block.type === "thinking" && isNoteSignature(block.signature) ? String(block.thinking ?? "") : "";
}

/** The parts of a stream event read here. */
interface StreamEvent {
  type?: string;
  index?: unknown;
  delta?: unknown;
}

/**
 * One session's stream, with its notes as text. A `thinking` block is held until its signature says whether it is one.
 * A note and the text beside it are paragraphs, and rows, of their own: the answer may follow a note in one message,
 * and its streamed copy has to match the final row exactly to be dropped for it. The text blocks of a cited answer
 * run on from one another, so only a note's edges get a break.
 */
export class ProgressNotes {
  private held: StreamDelta[] = [];
  private last: { index: unknown; note: boolean } | undefined;

  /** The deltas to send on for one event, given the ones it maps to. */
  take(event: StreamEvent, deltas: StreamDelta[]): StreamDelta[] {
    if (event.type === "ping") return deltas;
    if (event.type === "message_start") {
      this.held = [];
      this.last = undefined;
    }
    const delta = event.delta as { type?: unknown; signature?: unknown } | undefined;
    if (delta?.type === "thinking_delta") {
      this.held.push(...deltas);
      return [];
    }
    if (delta?.type === "signature_delta") return this.release(event.index, isNoteSignature(delta.signature));
    // Anything else ends a block still held: it was never signed, so it is reasoning.
    return [...this.release(event.index, false), ...this.apart(event.index, false, deltas)];
  }

  private release(index: unknown, note: boolean): StreamDelta[] {
    const held = this.held;
    this.held = [];
    return note ? this.apart(index, true, held.map((delta) => ({ ...delta, type: "text" as const }))) : held;
  }

  private apart(index: unknown, note: boolean, deltas: StreamDelta[]): StreamDelta[] {
    return deltas.map((delta) => {
      if (delta.type === "tool_use") this.last = undefined;
      if (delta.type !== "text") return delta;
      const meets = this.last !== undefined && this.last.index !== index && (this.last.note || note);
      this.last = { index, note };
      return meets ? { ...delta, content: `\n\n${delta.content}`, startsBlock: true } : delta;
    });
  }
}
