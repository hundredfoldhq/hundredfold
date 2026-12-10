/**
 * The token rules for what a Todo comment can address, shared by the gateway
 * (which acts on a comment), the page's picker (which writes one) and its chip
 * renderer (which highlights one), so all three read a comment the same way.
 *
 * Two rules live here: the `~` session tag, and the code a comment quotes
 * rather than addresses (shared with the `@mention` parser).
 */

/** How many characters of a session id a tag carries. */
export const SESSION_TAG_LENGTH = 8

/** A character that, directly before a `~`, makes it part of something else: a word, a path,
 *  an address, a strikethrough (`~~x~~`) or a doubled tilde. */
const NOT_A_TAG_BOUNDARY = /[A-Za-z0-9_.~/-]/
const TAG_CHAR = /[0-9A-Fa-f]/
/** What may continue a word after a tag's last character: a hex tag is no tag when more of
 *  it follows, so `~1f6a1e8bff` and a `~` before a longer word are left as text. A `-` before
 *  more of the word continues it too (`~1f6a1e8b-1234`), a trailing `-` is punctuation. */
const WORD_CHAR = /[A-Za-z0-9_]/

/** A session tag found in text: `start` is the `~`, `end` is one past its last character,
 *  `prefix` is the eight characters of the session id, lowercased. */
export interface SessionTagToken {
  prefix: string
  start: number
  end: number
}

function atBoundary(text: string, at: number): boolean {
  return at === 0 || !NOT_A_TAG_BOUNDARY.test(text[at - 1])
}

function endsTag(text: string, end: number): boolean {
  if (end >= text.length) return true
  if (WORD_CHAR.test(text[end])) return false
  return !(text[end] === "-" && end + 1 < text.length && WORD_CHAR.test(text[end + 1]))
}

/** Every `~` followed by eight hex characters, wherever it sits: the shape of a tag before the boundary rules
 *  decide whether it is one. For a reader that must line a tag up with the text it came from. */
export function scanTildeIds(text: string): SessionTagToken[] {
  const found: SessionTagToken[] = []
  for (let at = text.indexOf("~"); at !== -1; at = text.indexOf("~", at + 1)) {
    const end = at + 1 + SESSION_TAG_LENGTH
    if (end > text.length) break
    const id = text.slice(at + 1, end)
    if ([...id].every((c) => TAG_CHAR.test(c))) found.push({ prefix: id.toLowerCase(), start: at, end })
  }
  return found
}

/** Session tags in a run of prose, in order. Code is the caller's business: the markdown
 *  renderer works on the parsed tree, so code never reaches this function. */
export function scanSessionTags(prose: string): SessionTagToken[] {
  return scanTildeIds(prose).filter((token) => atBoundary(prose, token.start) && endsTag(prose, token.end))
}

/** A fenced code block, as CommonMark reads one: three or more backticks or
 *  tildes opening a line (a backtick fence's info string has no backticks),
 *  closed by a line of at least as many of the same character and nothing else,
 *  or by the end of the body. */
const FENCE = /^[ \t]*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*(?:\n[\s\S]*?)??(?:\n[ \t]*\1[`~]*[ \t]*(?=\n|$)|(?![\s\S]))/gm

/** The body with fenced blocks and inline code spans blanked: what a comment quotes is not addressed. */
export function withoutCode(body: string): string {
  return body.replace(FENCE, " ").replace(/`[^`\n]*`/g, " ")
}

/** Every session tag the gateway reads in a comment body, code skipped, with its position in the body itself.
 *  Code is blanked to spaces of the same length (newlines kept), so a tag's boundaries read exactly as they do
 *  after `withoutCode` and its offsets stay those of the body: a renderer marks these ranges and nothing else. */
export function sessionTagsInBody(body: string): SessionTagToken[] {
  const blank = (code: string) => code.replace(/[^\n]/g, " ")
  return scanSessionTags(body.replace(FENCE, blank).replace(/`[^`\n]*`/g, blank))
}

/** The session-id prefixes a comment tags, in order of first appearance, lowercased. Code is skipped. */
export function parseSessionTags(body: string): string[] {
  return [...new Set(sessionTagsInBody(body).map((token) => token.prefix))]
}

/** The `~query` being typed at the caret, if any. `start` is the `~`. The query may be empty
 *  (a bare `~`) and holds what is typed so far, which the picker matches against an id, an
 *  employee or a title. */
export function activeSessionTag(text: string, caret: number): { start: number; query: string } | null {
  let at = caret - 1
  while (at >= 0 && /[A-Za-z0-9_-]/.test(text[at])) at--
  if (at < 0 || text[at] !== "~" || !atBoundary(text, at)) return null
  return { start: at, query: text.slice(at + 1, caret) }
}

/** Replace the typed `~query` (from `start` to `caret`) with the tag for `sessionId` and a space, and say
 *  where the caret belongs afterwards. */
export function insertSessionTag(
  text: string,
  start: number,
  caret: number,
  sessionId: string,
): { value: string; caret: number } {
  const inserted = `~${sessionId.slice(0, SESSION_TAG_LENGTH).toLowerCase()} `
  return { value: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length }
}
