/**
 * Streamed reply text to speakable sentences (FR-005, FR-006). Deltas arrive in
 * arbitrary pieces; a sentence is handed on only once its end is certain, so
 * the first one can be spoken while the reply is still being written.
 *
 * What is never spoken: fenced code, table rows, paths, links, ids, markdown
 * marks (the last three by `toSpeakable`). It stays in the chat as text.
 */
import { TONES, type Tone } from "../shared/tone-tags.js";
import { toSpeakable } from "./speakable.js";

/** Longest run spoken without a terminator before it is cut at a comma or space. */
const MAX_UNBROKEN = 280;

const TABLE_ROW = /^\s*\|.*\|\s*$|^[\s|:+-]{3,}$/;
const LIST_MARKER = /^[ \t]*(?:[-*•]|\d+[.)])\s+/;
const PATH_TOKEN = /(?<![\w])(?:~|\.{0,2})(?:\/[\w.@+~-]+){2,}\/?|(?<![\w/])[\w.-]+(?:\/[\w.@+-]+)+\.[A-Za-z0-9]{1,8}\b/g;

/** A tone travels in the text as one private-use character, so it stays with its sentence however the text is cut. */
const TONE_MARK_BASE = 0xe000;
const TONE_MARKS = `[\\u{${TONE_MARK_BASE.toString(16)}}-\\u{${(TONE_MARK_BASE + TONES.length - 1).toString(16)}}]`;
const TONE_MARK = new RegExp(TONE_MARKS, "gu");
const LEADING_MARKS = new RegExp(`^(?:\\s*${TONE_MARKS})*`, "u");

/** A sentence ends at a terminator followed by space or a tone, or at a line break (as `splitTtsSentences`). */
const BOUNDARY = new RegExp(`(?<=[.!?…])(?:\\s+|(?=${TONE_MARKS}))|\\n+`, "gu");

/** A sentence from the splitter as its words and the tone they were given: the first, when there are several. */
export function takeTone(sentence: string): { text: string; tone?: Tone } {
  const [mark] = sentence.match(TONE_MARK) ?? [];
  if (!mark) return { text: sentence };
  return { text: withoutMarks(sentence).trim(), tone: TONES[mark.charCodeAt(0) - TONE_MARK_BASE] };
}

/** What decides how a line is read, its first characters above all, is decided without the marks. */
const withoutMarks = (text: string): string => text.replace(TONE_MARK, "");

/** A fence opener or closer. */
function isFence(line: string): boolean {
  return line.trimStart().startsWith("```");
}

/**
 * Whether a partly received line could still turn out to be code, a table row or a numbered list item (whose
 * "1." is not a sentence end), so it must wait for its line to finish.
 */
function undecidable(tail: string): boolean {
  const t = withoutMarks(tail).trimStart();
  return t.startsWith("|") || (t.startsWith("`") && t.length < 3) || isFence(t) || /^\d+[.)](\s|$)/.test(t);
}

/** One spoken sentence from a raw chunk, its tone in front, or "" when nothing in it is worth saying. */
export function speakableSentence(raw: string): string {
  const [mark = ""] = raw.match(TONE_MARK) ?? [];
  const spoken = toSpeakable(withoutMarks(raw).trimStart()).replace(PATH_TOKEN, " ").replace(/\s{2,}/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(spoken) ? mark + spoken : "";
}

export class SpeakableSplitter {
  /** Text of finished lines that passed the filter, not yet cut into sentences. */
  private pending = "";
  /** The line still being received. */
  private tail = "";
  private inFence = false;
  /** A tone with no words after it on its line: the next sentence's. */
  private carried = "";

  /** Take a reply delta; returns the sentences it completed. */
  push(delta: string): string[] {
    this.tail += delta;
    let at: number;
    while ((at = this.tail.indexOf("\n")) !== -1) {
      this.takeLine(this.tail.slice(0, at));
      this.tail = this.tail.slice(at + 1);
    }
    return this.cut(false);
  }

  /** What is pushed next is said in this tone, up to the end of its sentence, which {@link takeTone} reads it from. */
  tone(tone: Tone): void {
    this.tail += String.fromCharCode(TONE_MARK_BASE + TONES.indexOf(tone));
  }

  /** The reply ended: what is left is spoken as it is. */
  flush(): string[] {
    if (this.tail) this.takeLine(this.tail);
    this.tail = "";
    const out = this.cut(true);
    this.pending = "";
    this.carried = "";
    this.inFence = false;
    return out;
  }

  /** Whether text is held that has not yet made a sentence. */
  hasPending(): boolean {
    return takeTone(this.pending + this.tail).text.trim() !== "";
  }

  /** Forget everything held, as a barge-in does to a reply nobody will hear the rest of. */
  reset(): void {
    this.pending = "";
    this.tail = "";
    this.carried = "";
    this.inFence = false;
  }

  private takeLine(marked: string): void {
    const line = withoutMarks(marked);
    if (isFence(line)) {
      this.inFence = !this.inFence;
      return;
    }
    if (this.inFence || TABLE_ROW.test(line)) return;
    const [marks] = LEADING_MARKS.exec(marked)!;
    this.pending += `${marks}${marked.slice(marks.length).replace(LIST_MARKER, "")}\n`;
  }

  private cut(final: boolean): string[] {
    const tail = !this.inFence && !undecidable(this.tail) ? this.tail : "";
    const text = this.pending + tail;
    const sentences: string[] = [];
    let last = 0;
    for (const match of text.matchAll(BOUNDARY)) {
      sentences.push(text.slice(last, match.index));
      last = match.index + match[0].length;
    }
    let rest = text.slice(last);
    // A long run with no terminator is cut at its last comma or space so speech can start.
    while (rest.length > MAX_UNBROKEN) {
      const window = rest.slice(0, MAX_UNBROKEN);
      const comma = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "));
      const space = window.lastIndexOf(" ");
      const stop = comma > 40 ? comma + 1 : space > 0 ? space : MAX_UNBROKEN;
      sentences.push(rest.slice(0, stop));
      last += stop;
      rest = rest.slice(stop);
    }
    if (final && rest.trim()) {
      sentences.push(rest);
      last = text.length;
    }
    this.consume(last, tail.length);
    return sentences.map((sentence) => this.withCarried(sentence)).filter((sentence) => sentence.length > 0);
  }

  private withCarried(raw: string): string {
    const marked = raw.match(TONE_MARK) ? raw : this.carried + raw;
    const sentence = speakableSentence(marked);
    this.carried = sentence ? "" : (marked.match(TONE_MARK)?.[0] ?? "");
    return sentence;
  }

  /** Drop the first `used` characters of the scanned text from the buffers it came from. */
  private consume(used: number, tailLength: number): void {
    const fromPending = Math.min(used, this.pending.length);
    this.pending = this.pending.slice(fromPending);
    const fromTail = used - fromPending;
    if (fromTail > 0 && tailLength > 0) this.tail = this.tail.slice(fromTail);
  }
}
