/**
 * Words found in people's notes, for a person's search and for an agent's `people:` (FR-016). The caller names the notes
 * the reader may read, and no other is read, matched or counted (FR-032). Notes with a word in their title come first, and
 * the newest first among each.
 */
import type { Database } from "better-sqlite3"

/** What of a note a match is shown from. */
export interface NoteHit {
  id: string
  title: string
  body: string
  /** A few words round the first match, each matched word between the two marks. Absent where no words were asked for. */
  snippet?: string
  /** Where that first match is. */
  field?: "title" | "body"
}

/** Letters and numbers, which is what the index takes a word to be made of. */
type Marks = readonly [open: string, close: string]

const WORD = "[\\p{L}\\p{N}\\p{Co}]"
const SHOWN_BEFORE = 40
const SHOWN_AFTER = 80

/** The plain letter under an accented one, in lower case, and never longer or shorter than what it stands for. */
function foldLetter(letter: string): string {
  const plain = letter.normalize("NFD")[0]!.toLowerCase()
  if (plain.length === letter.length) return plain
  const lower = letter.toLowerCase()
  return lower.length === letter.length ? lower : letter
}

/** The same length as what it is given, so that a place in one is the same place in the other. */
/** Only the scripts with accents are gone through letter by letter: the rest need no more than lower case. */
const fold = (text: string): string => text.replace(/[\u00c0-\u024f\u0370-\u04ff\u1e00-\u1fff]/g, foldLetter).toLowerCase()

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A word as typed, as the start of a word: what stands between its parts may be anything that is not one. */
function pattern(term: string): string | undefined {
  const parts = fold(term.normalize("NFC")).match(new RegExp(`(?:${WORD}|\\p{M})+`, "gu"))
  if (!parts) return undefined
  const letters = (part: string): string => [...part].filter((one) => !/\p{M}/u.test(one)).map(escaped).join("\\p{M}*")
  return `(?<!${WORD})${parts.map(letters).join(`\\p{M}*[^\\p{L}\\p{N}\\p{Co}]+`)}\\p{M}*`
}

export interface Wanted {
  /** One for each word typed. A note is found only where every one of them matches. */
  each: RegExp[]
  /** The first match of any, and every one from `lastIndex` on. */
  first: RegExp
  all: RegExp
}

/** The words as they are looked for: undefined where there are none, and null where none of them is a word. */
export function wantedWords(words: string): Wanted | null | undefined {
  const typed = words.split(/\s+/).filter(Boolean)
  if (!typed.length) return undefined
  const patterns = typed.flatMap((term) => pattern(term) ?? [])
  if (!patterns.length) return null
  const any = patterns.join("|")
  return { each: patterns.map((one) => new RegExp(one, "u")), first: new RegExp(any, "u"), all: new RegExp(any, "gu") }
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ")

/** The words round the match at `from`, with every match among them marked. */
function around(text: string, folded: string, from: number, all: RegExp, [open, close]: Marks): string {
  const start = Math.max(0, from - SHOWN_BEFORE)
  const end = Math.min(text.length, from + SHOWN_AFTER)
  let out = ""
  let done = start
  // From the start of what is shown but over the whole text, so that the middle of a word is not taken for its start.
  all.lastIndex = start
  for (const found of folded.matchAll(all)) {
    if (found.index >= end) break
    out += text.slice(done, found.index) + open + text.slice(found.index, found.index + found[0].length) + close
    done = found.index + found[0].length
  }
  all.lastIndex = 0
  const shown = `${start > 0 ? "…" : ""}${out}${text.slice(done, end)}${end < text.length ? "…" : ""}`
  // A cut may fall inside a character of two halves.
  return oneLine(shown.replace(/\p{Cs}/gu, "")).trim()
}

interface Row {
  id: string
  title: string
  body: string | null
}

const ROWS = `SELECT n.id, n.title, f.body FROM json_each(?) j
    CROSS JOIN human_notes n ON n.id = j.value
    LEFT JOIN human_notes_fts f ON f.rowid = n.num
  ORDER BY n.updated_at DESC, n.id`

/** Whether any of the words is in a title. */
export const inTitle = (wanted: Wanted, title: string): boolean => wanted.first.test(fold(title))

interface Matched {
  hit: NoteHit
  titled: boolean
}

function match(row: Row, wanted: Wanted, marks: Marks): Matched | undefined {
  const body = row.body ?? ""
  const foldedTitle = fold(row.title)
  const foldedBody = fold(body)
  if (!wanted.each.every((one) => one.test(foldedTitle) || one.test(foldedBody))) return undefined
  const titled = wanted.first.test(foldedTitle)
  const inBody = wanted.first.exec(foldedBody)
  const hit = { id: row.id, title: row.title, body }
  if (!inBody) {
    const snippet = around(row.title, foldedTitle, wanted.first.exec(foldedTitle)!.index, wanted.all, marks)
    return { titled, hit: { ...hit, field: "title", snippet } }
  }
  return { titled, hit: { ...hit, field: "body", snippet: around(body, foldedBody, inBody.index, wanted.all, marks) } }
}

export interface NoteSearch {
  /** Undefined for every one of the notes. */
  wanted: Wanted | null | undefined
  limit?: number
  /** What is put round a matched word. */
  marks?: Marks
}

/** The notes among `ids` that every word is in. With no words, all of them, the newest first. */
export function searchNotes(
  db: Database, ids: readonly string[], { wanted, limit, marks = ["«", "»"] }: NoteSearch,
): NoteHit[] {
  if (wanted === null || ids.length === 0) return []
  const titled: NoteHit[] = []
  const rest: NoteHit[] = []
  for (const row of db.prepare(ROWS).iterate(JSON.stringify(ids)) as IterableIterator<Row>) {
    if (!wanted) {
      rest.push({ id: row.id, title: row.title, body: row.body ?? "" })
      continue
    }
    const found = match(row, wanted, marks)
    if (found) (found.titled ? titled : rest).push(found.hit)
  }
  return [...titled, ...rest].slice(0, limit)
}
