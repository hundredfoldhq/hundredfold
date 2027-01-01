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

type Marks = readonly [open: string, close: string]

/** Letters and numbers, which is what a word is made of. */
const WORD = "[\\p{L}\\p{N}\\p{Co}]"
/** The marks written after a letter belong to it. */
const MARKS = "\\p{M}*"
/**
 * What may stand between two parts of a word typed: anything that is no part of a word. It starts with something that is
 * no mark either, so that the marks before it are the letter's.
 */
const BETWEEN = `${MARKS}[^\\p{L}\\p{N}\\p{M}\\p{Co}][^\\p{L}\\p{N}\\p{Co}]*`
/** Written with no spaces between words, so a word is looked for anywhere in a run of them. */
const UNSPACED = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u
/** As many runs of letters as one search looks for. Words past that are not looked for. */
const PARTS_MAX = 32
/** As many letters as are looked for of a word that starts in a script written with no spaces. */
const UNSPACED_MAX = 32
const SHOWN_BEFORE = 40
const SHOWN_AFTER = 80

/** For the scripts with accented letters, in lower case: the plain letter under each, and every way each one is written. */
const PLAIN = new Map<string, string>()
const WRITTEN = new Map<string, string>()

/** A sigma at the end of a word has a shape of its own. */
const under = (plain: string, letter: string): void => {
  PLAIN.set(letter, plain)
  WRITTEN.set(plain, (WRITTEN.get(plain) ?? plain) + letter)
}
under("σ", "ς")
for (const [from, to] of [[0x00c0, 0x024f], [0x0370, 0x04ff], [0x1e00, 0x1fff]] as const) {
  for (let code = from; code <= to; code += 1) {
    const letter = String.fromCharCode(code).toLowerCase()
    const plain = letter.normalize("NFD")[0]!
    if (letter.length === 1 && plain !== letter && PLAIN.get(letter) === undefined) under(plain, letter)
  }
}

/** In lower case, and the same length, so that a place in one is the same place in the other. */
const lower = (text: string): string => text.replace(/İ/g, "i").toLowerCase()

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The runs of plain letters of each word typed, as many as a search takes. A word with no letter or number has none. */
function typedParts(words: string): string[][] {
  const all: string[][] = []
  let count = 0
  for (const term of words.split(/\s+/)) {
    const plain = [...lower(term.normalize("NFC"))].map((letter) => PLAIN.get(letter) ?? letter).join("").replace(/\p{M}/gu, "")
    const parts = plain.match(new RegExp(`${WORD}+`, "gu"))
    if (!parts) continue
    count += parts.length
    if (count > PARTS_MAX) break
    all.push(parts)
  }
  return all
}

/** A letter as it may be found: with any accent it has. */
const anyForm = (letter: string): string => {
  const forms = WRITTEN.get(letter)
  return forms ? `[${forms}]` : escaped(letter)
}

/** A word as typed, as the start of a word: what stands between its parts may be anything that is not one. */
function patternOf(typed: readonly string[]): string {
  const unspaced = UNSPACED.test(typed[0]!)
  const long = unspaced && [...typed[0]!].length > UNSPACED_MAX
  // What is past that is passed over, and so is what was typed after it.
  const parts = long ? [[...typed[0]!].slice(0, UNSPACED_MAX).join("")] : typed
  const [head, ...rest] = parts.map((part) => [...part].map(anyForm))
  const [first, ...letters] = head!
  // Looked for and then looked behind, which is far quicker than the other way about.
  const start = unspaced ? first! : `${first}(?<!${WORD}${MARKS}${first})`
  const word = [[start, ...letters].join(MARKS), ...rest.map((part) => part.join(MARKS))].join(BETWEEN)
  return `${word}${MARKS}`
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
  if (!words.trim()) return undefined
  const patterns = typedParts(words).map(patternOf)
  if (!patterns.length) return null
  const any = patterns.join("|")
  return { each: patterns.map((one) => new RegExp(one, "u")), first: new RegExp(any, "u"), all: new RegExp(any, "gu") }
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ")

/** The words round the first match, which is at `from`, with every match among them marked. */
function around(text: string, lowered: string, from: number, all: RegExp, [open, close]: Marks): string {
  const start = Math.max(0, from - SHOWN_BEFORE)
  const end = Math.min(text.length, from + SHOWN_AFTER)
  let out = ""
  let done = start
  // From the match on but over the whole text, so that the middle of a word is not taken for its start.
  all.lastIndex = from
  for (const found of lowered.matchAll(all)) {
    if (found.index >= end) break
    const ends = found.index + found[0].length
    out += text.slice(done, found.index) + open + text.slice(found.index, ends) + close
    done = ends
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
export const inTitle = (wanted: Wanted, title: string): boolean => wanted.first.test(lower(title))

interface Matched {
  hit: NoteHit
  titled: boolean
}

function match(row: Row, wanted: Wanted, marks: Marks): Matched | undefined {
  const body = row.body ?? ""
  const title = lower(row.title)
  const words = lower(body)
  if (!wanted.each.every((one) => one.test(title) || one.test(words))) return undefined
  const inTheTitle = wanted.first.exec(title)
  const inBody = wanted.first.exec(words)
  const hit = { id: row.id, title: row.title, body }
  const titled = inTheTitle !== null
  if (!inBody) return { titled, hit: { ...hit, field: "title", snippet: around(row.title, title, inTheTitle!.index, wanted.all, marks) } }
  return { titled, hit: { ...hit, field: "body", snippet: around(body, words, inBody.index, wanted.all, marks) } }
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
      // Already in order, so no more is read than is given.
      if (rest.length === limit) break
      continue
    }
    const found = match(row, wanted, marks)
    if (found) (found.titled ? titled : rest).push(found.hit)
  }
  return [...titled, ...rest].slice(0, limit)
}
