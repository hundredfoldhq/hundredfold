/** Which addresses written by an agent may become something the editor follows or loads. */

/** The schemes the editor itself allows in a link. */
const LINK_SCHEMES = new Set(["http:", "https:", "ftp:", "sftp:", "mailto:", "tel:"])
/** A block of a note, after its address. */
const ANCHOR = "(#[A-Za-z0-9_-]+)?"
const NOTE_FILE = new RegExp(`^people/([A-Za-z0-9_-]+)\\.md${ANCHOR}$`)
const NOTE_PAGE = new RegExp(`^/notes/people/([A-Za-z0-9_-]+)${ANCHOR}$`)
const AGENT_FILE = /^knowledge\/([^#?]+)\.md$/
const AGENT_PAGE = /^\/notes\/(?:all\/|f\/[^/#?]+\/)?n\/([^#?]+)$/

const schemeOf = (address: string): string | null => {
  try {
    return new URL(address).protocol
  } catch {
    return null
  }
}

const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** The person's note an app address names. */
export const personNoteAt = (address: string): string | undefined => NOTE_PAGE.exec(address)?.[1]

/** The title a Markdown link to a person's note has where the note's title is what it shows. */
export const NOTE_MARK = "note"

/** Whether these words, linked to this address, are a link that shows the note's title. */
export const isNoteChip = (words: string, address: string): boolean =>
  /^ +$/.test(words) && personNoteAt(address) !== undefined

const inKnowledge = (path: string): boolean => path.split("/").every((part) => part !== "" && part !== "." && part !== "..")

/** The app's address for a note an agent names by its file, or null. */
function notePage(address: string): string | null {
  const person = NOTE_FILE.exec(address)
  if (person) return `/notes/people/${person[1]}${person[2] ?? ""}`
  const agent = AGENT_FILE.exec(address)
  if (!agent || !inKnowledge(agent[1]!)) return null
  return `/notes/all/n/${agent[1]!.split("/").map((part) => encodeURIComponent(decoded(part))).join("/")}`
}

/** The file an agent knows a note by, for the app's address of it; any other address as it is. */
export function noteFile(address: string): string {
  const person = NOTE_PAGE.exec(address)
  if (person) return `people/${person[1]}.md${person[2] ?? ""}`
  const agent = AGENT_PAGE.exec(address)
  const path = agent?.[1]!.split("/").map(decoded).join("/")
  return path && inKnowledge(path) ? `knowledge/${path}.md` : address
}

/**
 * The address a link is stored with, or null when it must stay words. A note's address becomes the app's address
 * for that note.
 */
export function linkAddress(address: string): string | null {
  if (NOTE_PAGE.test(address)) return address
  const note = notePage(address)
  if (note) return note
  const scheme = schemeOf(address)
  return scheme !== null && LINK_SCHEMES.has(scheme) ? address : null
}

/** A picture that is on the internet. It loads when clicked, never by itself. */
export function isRemotePicture(address: string): boolean {
  const scheme = schemeOf(address)
  return scheme === "http:" || scheme === "https:"
}
