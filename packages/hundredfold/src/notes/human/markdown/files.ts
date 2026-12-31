/**
 * Which lines that are only a link to one of the note's files are that file. What a line is comes from the block it
 * was written from, whatever it looks like: a person's paragraph that links to a file stays a paragraph. Only a line
 * that is new is judged by its looks, and is the file only if it is written exactly as that file is.
 */
import { PAGE } from "./canvas.js"
import { type FileLink, parse, type ParseOptions } from "./parse.js"
import type { NoteRead } from "./read.js"

/** A page's Markdown, or a card's by its name. */
export interface Part {
  part: string
  text: string
}

export interface Judged {
  before: (part: string) => ParseOptions
  after: (part: string) => ParseOptions
}

interface Line extends FileLink {
  part: string
  file: boolean
}

const keyOf = (part: string, { line, at }: FileLink): string => `${part} ${line} ${at}`

/** The lines of these parts that could be read as a file, each with what `is` says of it. */
function candidates(parts: Part[], options: ParseOptions, is: (part: string, link: FileLink) => boolean): Line[] {
  return parts.flatMap(({ part, text }) => {
    const found = new Map<string, Line>()
    const isFileLine = (link: FileLink): boolean => {
      const file = is(part, link)
      found.set(keyOf(part, link), { ...link, part, file })
      return file
    }
    parse(text, { ...options, isFileLine })
    return [...found.values()]
  })
}

/** Gives each sent line what the read line it was written from was: the same line, or else one to the same file. */
function carried(read: Line[], sent: Line[], written: (line: Line) => boolean): Set<string> {
  const left = [...read]
  const from = new Map<Line, Line>()
  const claim = (line: Line, match: (was: Line) => boolean): void => {
    const at = from.has(line) ? -1 : left.findIndex(match)
    if (at >= 0) from.set(line, left.splice(at, 1)[0])
  }
  const same = (line: Line) => (was: Line) => was.address === line.address && was.name === line.name
  // In its own place first: of two lines that now read alike, the one still there is the one it was.
  sent.forEach((line, i) => claim(line, (was) => was === read[i] && same(line)(was)))
  for (const line of sent) claim(line, same(line))
  for (const line of sent) claim(line, (was) => was.address === line.address)
  return new Set(sent.filter((line) => from.get(line)?.file ?? written(line)).map((line) => keyOf(line.part, line)))
}

export function judgeFiles(read: NoteRead, was: Part[], sent: Part[], options: ParseOptions): Judged {
  const attached = new Set(read.attached)
  const owners = (part: string) => (part === PAGE ? read.page : (read.cards[part] ?? {}))
  const fromRead = (part: string, link: FileLink): boolean => attached.has(owners(part)[link.line])
  const files = Object.entries(read.files)
  const written = ({ address, name }: Line): boolean =>
    files.some(([at, file]) => at === address && file.attachment && file.name === name)
  // A note with no files has no line to judge.
  const any = files.some(([, file]) => file.attachment)
  const yes = any ? carried(candidates(was, options, fromRead), candidates(sent, options, () => false), written) : null
  return {
    before: (part) => ({ ...options, isFileLine: (link) => fromRead(part, link) }),
    after: (part) => ({ ...options, isFileLine: (link) => yes?.has(keyOf(part, link)) === true }),
  }
}
