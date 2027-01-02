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

/** Only what the model is told to write, letter for letter: every chat goes through here, and "[Tone: formal]" is somebody's text. */
const TAGS = TONES.map((tone) => `[tone:${tone}]`);
const TAG = new RegExp(`\\[tone:(${TONES.join("|")})\\]`);

/** Where a chunk ends in what may be the start of a tag, or its length. */
function openingAt(text: string): number {
  const at = text.lastIndexOf("[");
  return at !== -1 && TAGS.some((tag) => tag.startsWith(text.slice(at))) ? at : text.length;
}

/** Whether these marks, in order, leave one open: each opens, or closes the same one before it. */
function leavesOpen(marks: Iterable<string>): boolean {
  let open = "";
  for (const mark of marks) {
    if (!open) open = mark;
    else if (open === mark) open = "";
  }
  return open !== "";
}

/** Whether what comes after `text` is in a code block, or in code on its last line. */
function endsInCode(text: string): boolean {
  const fences = Array.from(text.matchAll(/^[ \t]*(```|~~~)/gm), (match) => match[1]!);
  const ticks = text.slice(text.lastIndexOf("\n") + 1).match(/`+/g) ?? [];
  return leavesOpen(fences) || leavesOpen(ticks);
}
/** What makes a run of characters a word. Read one code unit at a time, so half of an emoji (`Cs`) counts. */
const IN_WORD = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Cs}]/u;

/** A tag glued to a word, whatever closes that word, leaves the space behind it, or two words would join. A loop, since
 *  a pattern would start again from every character of a long run without spaces. */
function endsWord(text: string): boolean {
  for (let at = text.length - 1; at >= 0 && !/\s/.test(text[at]!); at--) if (IN_WORD.test(text[at]!)) return true;
  return false;
}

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
      // A tag in code is being written about, not used.
      if (endsInCode(this.shown)) this.show(tag[0], out);
      else {
        this.afterTag = true;
        out.push({ type: "tone", content: tag[1]! });
      }
      text = text.slice(tag.index + tag[0].length);
    }
    const opening = openingAt(text);
    this.held = text.slice(opening);
    this.show(text.slice(0, opening), out);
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
      if (!endsWord(this.shown)) rest = rest.replace(this.shown.trim() ? /^[ \t]+/ : /^\s+/, "");
      if (rest || endsWord(this.shown)) this.afterTag = false;
    }
    if (!rest) return;
    this.shown += rest;
    out.push({ type: "text", content: rest });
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
    const { startsBlock, ...rest } = delta;
    if (startsBlock) this.endBlock();
    let opens = startsBlock;
    for (const piece of this.filter.push(delta.content)) {
      if (piece.type !== "text") this.send(piece);
      else {
        this.send({ ...rest, content: piece.content, ...(opens ? { startsBlock: true } : {}) });
        opens = false;
      }
    }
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
