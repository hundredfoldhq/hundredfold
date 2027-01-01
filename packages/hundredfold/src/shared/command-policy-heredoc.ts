/** Here-documents in a shell text, for the command policy. */

/** One piece of shell text: quoted, an escape, a comment, a here-string's operator, a heredoc's (its `-` and delimiter captured), a newline, or other text. */
const PIECE =
  /\$\$|\$'(?:\\[\s\S]|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|(?<=^|[\s;&|()])#[^\n]*|<<<|<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s'"\\;&|()<>])+)|\n|[^$'"\\#<\n]+|[\s\S]/g;

interface Heredoc {
  delimiter: string;
  /** `<<-`: tabs in front of the closing delimiter are dropped. */
  tabs: boolean;
  /** Whether the shell expands `$( )` and backticks in its text: no part of its delimiter is quoted. */
  expands: boolean;
}

/** Where the line that closes `heredoc` starts and where the text after it does, looking from `from`, the start of a line. */
function closingLine(text: string, heredoc: Heredoc, from: number): { start: number; end: number } | undefined {
  const { delimiter, tabs } = heredoc;
  for (let at = text.indexOf(delimiter, from); at >= 0; at = text.indexOf(delimiter, at + 1)) {
    const end = at + delimiter.length;
    if (end < text.length && text[end] !== "\n") continue;
    let start = at;
    while (tabs && start > from && text[start - 1] === "\t") start--;
    if (start === from || text[start - 1] === "\n") return { start, end: Math.min(end + 1, text.length) };
  }
  return undefined;
}

/** The heredoc a `<<` with this `-` and delimiter opens. */
function heredocOf(dash: string | undefined, word: string): Heredoc {
  return { delimiter: word.replace(/['"\\]/g, ""), tabs: dash === "-", expands: !/['"\\]/.test(word) };
}

/** {@link closingLine}, asked once of each delimiter that closes nothing: from further on it does not either. */
function closingLines(text: string): (heredoc: Heredoc, from: number) => ReturnType<typeof closingLine> {
  const unclosed = new Set<string>();
  return (heredoc, from) => {
    const key = `${heredoc.tabs}${heredoc.delimiter}`;
    const closing = heredoc.delimiter && !unclosed.has(key) ? closingLine(text, heredoc, from) : undefined;
    if (!closing) unclosed.add(key);
    return closing;
  };
}

/**
 * `text` with the body of each heredoc replaced by what `expansions` gives for
 * it, or by nothing where its delimiter is quoted: a quote in one opens no string
 * on the lines after it. Undefined when there is none. A `<<` whose delimiter
 * closes nothing (`$((1<<2))`) is left alone.
 */
export function withoutHeredocs(text: string, expansions: (body: string) => string): string | undefined {
  if (!text.includes("<<")) return undefined;
  const scan = new RegExp(PIECE);
  const closingFrom = closingLines(text);
  let pending: Heredoc[] = [];
  let out = "";
  let kept = 0;
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const [piece, dash, word] = match;
    if (word) pending.push(heredocOf(dash, word));
    if (piece !== "\n") continue;
    for (const heredoc of pending) {
      const from = scan.lastIndex;
      const closing = closingFrom(heredoc, from);
      if (!closing) continue;
      out += text.slice(kept, from) + (heredoc.expands ? expansions(text.slice(from, closing.start)) : "");
      kept = closing.end;
      scan.lastIndex = closing.end;
    }
    pending = [];
  }
  return kept === 0 ? undefined : out + text.slice(kept);
}
