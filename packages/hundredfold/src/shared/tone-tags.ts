/**
 * How the model says a sentence should sound: `[tone:happy]` in front of it. The tag is for the speech provider alone.
 * It comes out of everything an engine writes as it enters the gateway (`hidingToneTags`, on every engine run), so no
 * chat, stored message, connector or parent session sees one. The voice pipeline gets it as a `tone` delta in its place.
 */
import type { EngineRunOpts, StreamDelta } from "./types.js";

/** The tones a provider can be asked for (`EMOTIONS` in ming_server.py). */
export const TONES = ["happy", "sad", "angry", "surprised", "fearful", "disgusted"] as const;
export type Tone = (typeof TONES)[number];

export const isTone = (name: string): name is Tone => (TONES as readonly string[]).includes(name);

const TAG = /\[tone: ?([a-z]{1,20}) ?\]/i;
/** The end of a chunk that may be the start of a tag. */
const OPENING = /\[(?:t(?:o(?:n(?:e(?:: ?[a-z]{0,20} ?)?)?)?)?)?$/i;
/** A tag straight after one of these leaves the space behind it, or two words would join. */
const ENDS_WORD = /[\p{L}\p{N}.,!?;:…)\]]$/u;

type Piece = { type: "text" | "tone"; content: string };

/** Takes the tags out of one block of text, however it is cut into chunks. */
class ToneTagFilter {
  /** What has been let through, to tell where a tag stands. */
  private shown = "";
  private held = "";
  private afterTag = false;

  push(chunk: string): Piece[] {
    const out: Piece[] = [];
    let text = this.held + chunk;
    for (let tag = TAG.exec(text); tag; tag = TAG.exec(text)) {
      this.show(text.slice(0, tag.index), out);
      if (this.inCode()) this.show(tag[0], out);
      else {
        this.afterTag = true;
        out.push({ type: "tone", content: tag[1]!.toLowerCase() });
      }
      text = text.slice(tag.index + tag[0].length);
    }
    const opening = OPENING.exec(text);
    this.held = opening ? opening[0] : "";
    this.show(opening ? text.slice(0, opening.index) : text, out);
    return out;
  }

  /** The block is over: an unfinished tag was text. */
  flush(): Piece[] {
    const out: Piece[] = [];
    this.show(this.held, out);
    this.held = "";
    return out;
  }

  private show(text: string, out: Piece[]): void {
    let rest = text;
    if (this.afterTag && rest) {
      if (!ENDS_WORD.test(this.shown)) rest = rest.replace(this.shown.trim() ? /^[ \t]+/ : /^\s+/, "");
      if (rest || ENDS_WORD.test(this.shown)) this.afterTag = false;
    }
    if (!rest) return;
    this.shown += rest;
    out.push({ type: "text", content: rest });
  }

  /** A tag in code is being written about, not used. */
  private inCode(): boolean {
    return this.shown.endsWith("`") || (this.shown.match(/^[ \t]*```/gm)?.length ?? 0) % 2 === 1;
  }
}

/** A whole text without its tags. */
export function withoutToneTags(text: string): string {
  if (!TAG.test(text)) return text;
  const filter = new ToneTagFilter();
  return [...filter.push(text), ...filter.flush()].map((piece) => (piece.type === "text" ? piece.content : "")).join("");
}

const ENDS_BLOCK: ReadonlySet<StreamDelta["type"]> = new Set(["tool_use", "block", "thinking"]);

/** One run's stream, without its tags. */
class ToneTagStream {
  private filter = new ToneTagFilter();

  constructor(private readonly send: (delta: StreamDelta) => void) {}

  take(delta: StreamDelta): void {
    if (delta.sidechain || typeof delta.content !== "string") return this.send(delta);
    if (delta.type === "text") return this.text(delta);
    if (delta.type === "text_snapshot") return this.snapshot(delta);
    if (ENDS_BLOCK.has(delta.type)) this.endBlock();
    this.send(delta);
  }

  endBlock(): void {
    for (const piece of this.filter.flush()) this.send(piece);
    this.filter = new ToneTagFilter();
  }

  private text(delta: StreamDelta): void {
    for (const piece of this.filter.push(delta.content)) this.send(piece.type === "text" ? { ...delta, content: piece.content } : piece);
  }

  /** It replaces the block, whose tones were passed on as they streamed. */
  private snapshot(delta: StreamDelta): void {
    this.filter = new ToneTagFilter();
    const shown = this.filter.push(delta.content).map((piece) => (piece.type === "text" ? piece.content : ""));
    this.send({ ...delta, content: shown.join("") });
  }
}

/** The options to run an engine with so that no tag it writes gets further, and `finish`, to call once it has run. */
export function hidingToneTags(opts: EngineRunOpts): { opts: EngineRunOpts; finish: () => void } {
  const { onStream, onLateRecovery } = opts;
  const stream = new ToneTagStream((delta) => onStream?.(delta));
  return {
    opts: {
      ...opts,
      ...(onStream ? { onStream: (delta) => stream.take(delta) } : {}),
      ...(onLateRecovery ? { onLateRecovery: (late) => onLateRecovery({ ...late, result: withoutToneTags(late.result) }) } : {}),
    },
    finish: () => stream.endBlock(),
  };
}
